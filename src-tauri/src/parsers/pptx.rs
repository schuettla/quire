use std::collections::HashMap;
use std::fs::File;
use std::path::Path;

use roxmltree::Node;
use serde_json::{json, Value};
use zip::ZipArchive;

use super::{
    normalize_text, office_thumbnail, read_zip_text, zip_image_data_url, EmbedImageBudget,
    ParsedDocument,
};

/// Default slide size when `presentation.xml` does not declare one (10in x 7.5in).
const DEFAULT_SLIDE_CX: f64 = 9_144_000.0;
const DEFAULT_SLIDE_CY: f64 = 6_858_000.0;

/// Parse a PowerPoint presentation into slide records.
///
/// Besides the flat title/bullets/table fields used across search, export and
/// annotations, every slide with real shape geometry also gets `shapes`: an
/// absolutely positioned list of text boxes, pictures, tables and filled
/// rectangles measured in EMU (English Metric Units), plus the slide size and
/// background. The reader renders that geometry directly so each slide looks
/// like it does in PowerPoint instead of a generic template.
pub fn parse(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let meta = super::read_office_core_properties(path).unwrap_or_default();
    let file = File::open(path).map_err(|e| format!("Could not open PPTX: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid PPTX archive: {e}"))?;

    // Read presentation.xml to learn the slide order; fall back to numeric order
    // over ppt/slides/slideN.xml when relationships are unavailable.
    let mut slide_paths = presentation_slide_order(&mut archive);
    if slide_paths.is_empty() {
        let mut indices: Vec<usize> = (0..archive.len())
            .filter_map(|i| {
                let name = archive.by_index(i).ok()?.name().ok()?.to_string();
                name.strip_prefix("ppt/slides/slide")
                    .and_then(|rest| rest.strip_suffix(".xml"))
                    .and_then(|n| n.parse::<usize>().ok())
            })
            .collect();
        indices.sort_unstable();
        slide_paths = indices
            .into_iter()
            .map(|n| format!("ppt/slides/slide{n}.xml"))
            .collect();
    }

    let (slide_cx, slide_cy) = presentation_slide_size(&mut archive);
    let theme = parse_theme(&mut archive);

    let mut slides: Vec<Value> = Vec::new();
    let mut deck_title: Option<String> = None;
    let mut image_budget = EmbedImageBudget::new(6_000_000, 24);

    for (index, slide_path) in slide_paths.iter().enumerate() {
        let Some(raw) = read_zip_text(&mut archive, slide_path) else {
            continue;
        };
        let Ok(xml) = roxmltree::Document::parse(&raw) else {
            continue;
        };
        let number = index + 1;
        let speaker_notes = read_slide_notes(&mut archive, slide_path);
        let (rels, layout_path) = slide_relationships(&mut archive, slide_path);

        // Placeholder positions, backgrounds and text defaults live in the
        // slide layout and its master.
        let (layout_tpl, master_tpl) = load_templates(&mut archive, layout_path.as_deref(), &theme);

        let mut parsed: Vec<ParsedShape> = Vec::new();
        if let Some(tree) = xml
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "spTree")
        {
            let ctx = SlideParseCtx {
                layout: &layout_tpl,
                master: &master_tpl,
                theme: &theme,
            };
            walk_shapes(tree, None, &ctx, &mut parsed);
        }

        let has_geometry = parsed.iter().any(|s| s.rect.is_some());

        // Resolve embedded pictures (legacy `images` list + geometry shapes).
        let mut images: Vec<Value> = Vec::new();
        let mut resolved_images: Vec<Option<usize>> = vec![None; parsed.len()];
        for (i, shape) in parsed.iter().enumerate() {
            if shape.kind != "image" {
                continue;
            }
            let Some(rid) = shape.image_rid.as_deref() else {
                continue;
            };
            let Some(target) = rels.get(rid) else {
                continue;
            };
            if let Some(src) = zip_image_data_url(&mut archive, target, &mut image_budget) {
                resolved_images[i] = Some(images.len());
                images.push(json!({ "src": src }));
            }
        }

        // Flat fields (title, subtitle, bullets, table) keep working for search,
        // exports and the template renderer used when a slide has no geometry.
        let mut title = String::new();
        let mut subtitle = String::new();
        let mut bullets: Vec<String> = Vec::new();
        let mut table: Option<Value> = None;

        for shape in &parsed {
            if shape.kind == "table" {
                if let Some(t) = &shape.table {
                    if table.is_none() {
                        table = Some(t.clone());
                    }
                }
                continue;
            }
            if shape.kind != "text" {
                continue;
            }
            match shape.ph_type.as_deref() {
                Some("title") | Some("ctrTitle") => {
                    if title.is_empty() {
                        title = join_paragraphs(&shape.paragraphs, " ");
                    }
                }
                Some("subTitle") => {
                    if subtitle.is_empty() {
                        subtitle = join_paragraphs(&shape.paragraphs, " ");
                    }
                }
                _ => {
                    for para in &shape.paragraphs {
                        bullets.push(para.text.clone());
                    }
                }
            }
        }
        // Some decks use plain text boxes for titles. Use the first text
        // paragraph as a fallback when no title placeholder is present.
        if title.is_empty() {
            title = parsed
                .iter()
                .filter(|s| s.kind == "text")
                .flat_map(|s| s.paragraphs.iter())
                .map(|p| p.text.clone())
                .next()
                .unwrap_or_default();
        }
        if deck_title.is_none() && !title.is_empty() {
            deck_title = Some(title.clone());
        }

        let layout = if index == 0 && bullets.is_empty() && !title.is_empty() {
            "title"
        } else if table.is_some() && bullets.is_empty() {
            "table"
        } else {
            "bullets"
        };

        let slide_id = format!("{doc_id}-sl{number}");
        let bullet_values: Vec<Value> = bullets
            .iter()
            .enumerate()
            .map(|(bi, text)| {
                json!({
                    "id": format!("{doc_id}-sl{number}-b{bi}"),
                    "lead": "",
                    "text": text,
                })
            })
            .collect();

        let mut slide = json!({
            "id": slide_id,
            "number": number,
            "title": if title.is_empty() { format!("Slide {number}") } else { title },
            "layout": layout,
            "speakerNotes": speaker_notes,
            "speakerNotesBlockId": format!("{doc_id}-sl{number}-notes"),
        });
        if !subtitle.is_empty() {
            slide["subtitle"] = Value::String(subtitle);
        }
        if !bullet_values.is_empty() {
            slide["bullets"] = Value::Array(bullet_values);
        }
        if let Some(table) = table {
            slide["table"] = table;
        }
        if !images.is_empty() {
            slide["images"] = Value::Array(images);
        }

        if has_geometry {
            let background = slide_background(&xml, &theme)
                .or_else(|| layout_tpl.background.clone())
                .or_else(|| master_tpl.background.clone());
            let shapes = build_shape_json(
                &parsed,
                &resolved_images,
                &slide_id,
                slide_cx,
                slide_cy,
            );
            slide["widthEmu"] = json!(slide_cx.round() as i64);
            slide["heightEmu"] = json!(slide_cy.round() as i64);
            if let Some(bg) = background {
                slide["background"] = Value::String(bg);
            }
            slide["shapes"] = Value::Array(shapes);
        }

        slides.push(slide);
    }

    if slides.is_empty() {
        slides.push(json!({
            "id": format!("{doc_id}-sl1"),
            "number": 1,
            "title": meta.title.clone().unwrap_or_else(|| super::file_stem(path)),
            "layout": "title",
            "speakerNotes": "This presentation contains no readable slide text.",
            "speakerNotesBlockId": format!("{doc_id}-sl1-notes"),
        }));
    }

    let summary = slides
        .iter()
        .find_map(|slide| {
            let subtitle = slide.get("subtitle").and_then(Value::as_str).unwrap_or("");
            if !subtitle.is_empty() {
                return Some(subtitle.to_string());
            }
            slide.get("title").and_then(Value::as_str).map(str::to_string)
        })
        .map(|t| super::excerpt(&t, 240));

    Ok(ParsedDocument {
        title: meta.title.or(deck_title).or_else(|| Some(super::file_stem(path))),
        subtitle: None,
        authors: meta.authors,
        year: meta.year,
        publisher: meta.publisher,
        summary,
        total_pages: slides.len() as i64,
        slides: Some(slides),
        cover_image: office_thumbnail(path),
        ..ParsedDocument::default()
    })
}

// ---------------------------------------------------------------------------
// Geometry / colour model
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// Affine map applied to shapes nested inside a group shape.
#[derive(Clone, Copy, Debug)]
struct GroupMap {
    ax: f64,
    bx: f64,
    ay: f64,
    by: f64,
}

impl GroupMap {
    fn apply(&self, r: Rect) -> Rect {
        Rect {
            x: self.ax * r.x + self.bx,
            y: self.ay * r.y + self.by,
            w: r.w * self.ax.abs(),
            h: r.h * self.ay.abs(),
        }
    }
    fn compose(outer: &GroupMap, inner: &GroupMap) -> GroupMap {
        GroupMap {
            ax: outer.ax * inner.ax,
            bx: outer.ax * inner.bx + outer.bx,
            ay: outer.ay * inner.ay,
            by: outer.ay * inner.by + outer.by,
        }
    }
}

#[derive(Clone, Default)]
struct ParsedPara {
    text: String,
    size: f32,
    bold: bool,
    italic: bool,
    color: Option<String>,
    align: Option<String>,
    level: u8,
    bullet: bool,
    numbered: bool,
}

#[derive(Clone, Default)]
struct ParsedShape {
    /// "text" | "rect" | "image" | "table"
    kind: String,
    rect: Option<Rect>,
    rotation: f64,
    fill: Option<String>,
    valign: Option<String>,
    paragraphs: Vec<ParsedPara>,
    image_rid: Option<String>,
    table: Option<Value>,
    ph_type: Option<String>,
}

fn build_shape_json(
    parsed: &[ParsedShape],
    resolved_images: &[Option<usize>],
    slide_id: &str,
    slide_cx: f64,
    slide_cy: f64,
) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for (i, shape) in parsed.iter().enumerate() {
        if shape.kind == "image" && resolved_images[i].is_none() {
            continue;
        }
        let rect = shape.rect.or_else(|| match shape.kind.as_str() {
            "text" => Some(default_rect(shape.ph_type.as_deref(), slide_cx, slide_cy)),
            "table" => Some(Rect {
                x: slide_cx * 0.06,
                y: slide_cy * 0.24,
                w: slide_cx * 0.88,
                h: slide_cy * 0.62,
            }),
            "image" => Some(Rect {
                x: slide_cx * 0.2,
                y: slide_cy * 0.2,
                w: slide_cx * 0.6,
                h: slide_cy * 0.6,
            }),
            _ => None,
        });
        let Some(rect) = rect else {
            continue;
        };
        let shape_index = out.len();
        let round = |v: f64| (v * 100.0).round() / 100.0;
        let mut obj = json!({
            "kind": shape.kind,
            "x": round(rect.x),
            "y": round(rect.y),
            "w": round(rect.w),
            "h": round(rect.h),
        });
        if shape.rotation.abs() > 0.01 {
            obj["rotation"] = json!((shape.rotation * 100.0).round() / 100.0);
        }
        match shape.kind.as_str() {
            "text" => {
                if let Some(fill) = &shape.fill {
                    obj["fill"] = Value::String(fill.clone());
                }
                if let Some(valign) = &shape.valign {
                    obj["valign"] = Value::String(valign.clone());
                }
                let paragraphs: Vec<Value> = shape
                    .paragraphs
                    .iter()
                    .enumerate()
                    .map(|(pi, p)| {
                        let mut para = json!({
                            "id": format!("{slide_id}-s{shape_index}-p{pi}"),
                            "text": p.text,
                            "size": p.size,
                        });
                        if p.bold {
                            para["bold"] = Value::Bool(true);
                        }
                        if p.italic {
                            para["italic"] = Value::Bool(true);
                        }
                        if let Some(color) = &p.color {
                            para["color"] = Value::String(color.clone());
                        }
                        if let Some(align) = &p.align {
                            para["align"] = Value::String(align.clone());
                        }
                        if p.level > 0 {
                            para["level"] = json!(p.level);
                        }
                        if p.bullet {
                            para["bullet"] = Value::Bool(true);
                        }
                        if p.numbered {
                            para["numbered"] = Value::Bool(true);
                        }
                        para
                    })
                    .collect();
                obj["paragraphs"] = Value::Array(paragraphs);
            }
            "rect" => {
                if let Some(fill) = &shape.fill {
                    obj["fill"] = Value::String(fill.clone());
                }
            }
            "image" => {
                if let Some(image_index) = resolved_images[i] {
                    obj["imageIndex"] = json!(image_index);
                }
            }
            "table" => {
                if let Some(table) = &shape.table {
                    obj["table"] = table.clone();
                }
            }
            _ => {}
        }
        out.push(obj);
    }
    out
}

fn default_rect(ph_type: Option<&str>, cx: f64, cy: f64) -> Rect {
    match ph_type {
        Some("title") | Some("ctrTitle") => Rect {
            x: cx * 0.05,
            y: cy * 0.06,
            w: cx * 0.9,
            h: cy * 0.16,
        },
        Some("subTitle") => Rect {
            x: cx * 0.05,
            y: cy * 0.25,
            w: cx * 0.9,
            h: cy * 0.14,
        },
        _ => Rect {
            x: cx * 0.05,
            y: cy * 0.25,
            w: cx * 0.9,
            h: cy * 0.66,
        },
    }
}

fn rect_from_xfrm(xfrm: Node<'_, '_>) -> Option<Rect> {
    let off = child_el(xfrm, "off")?;
    let ext = child_el(xfrm, "ext")?;
    let x = attr_f64(off, "x")?;
    let y = attr_f64(off, "y")?;
    let w = attr_f64(ext, "cx")?;
    let h = attr_f64(ext, "cy")?;
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    Some(Rect { x, y, w, h })
}

fn group_map_from_xfrm(xfrm: Node<'_, '_>) -> Option<GroupMap> {
    let off = child_el(xfrm, "off")?;
    let ext = child_el(xfrm, "ext")?;
    let ch_off = child_el(xfrm, "chOff")?;
    let ch_ext = child_el(xfrm, "chExt")?;
    let ox = attr_f64(off, "x")?;
    let oy = attr_f64(off, "y")?;
    let ex = attr_f64(ext, "cx")?;
    let ey = attr_f64(ext, "cy")?;
    let cx = attr_f64(ch_off, "x")?;
    let cy = attr_f64(ch_off, "y")?;
    let cex = attr_f64(ch_ext, "cx").unwrap_or(0.0);
    let cey = attr_f64(ch_ext, "cy").unwrap_or(0.0);
    let ax = if cex > 0.0 { ex / cex } else { 1.0 };
    let ay = if cey > 0.0 { ey / cey } else { 1.0 };
    Some(GroupMap {
        ax,
        bx: ox - cx * ax,
        ay,
        by: oy - cy * ay,
    })
}

// ---------------------------------------------------------------------------
// Theme colours and fills
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Theme {
    colors: HashMap<String, String>,
}

impl Theme {
    fn resolve(&self, key: &str) -> Option<String> {
        let canonical = match key {
            "tx1" => "dk1",
            "bg1" => "lt1",
            "tx2" => "dk2",
            "bg2" => "lt2",
            other => other,
        };
        if let Some(c) = self.colors.get(canonical) {
            return Some(c.clone());
        }
        if let Some(c) = self.colors.get(key) {
            return Some(c.clone());
        }
        fallback_scheme_color(key).map(str::to_string)
    }
}

fn fallback_scheme_color(key: &str) -> Option<&'static str> {
    Some(match key {
        "dk1" | "tx1" => "000000",
        "lt1" | "bg1" => "FFFFFF",
        "dk2" | "tx2" => "44546A",
        "lt2" | "bg2" => "E7E6E6",
        "accent1" => "4472C4",
        "accent2" => "ED7D31",
        "accent3" => "A5A5A5",
        "accent4" => "FFC000",
        "accent5" => "5B9BD5",
        "accent6" => "70AD47",
        "hlink" => "0563C1",
        "folHlink" => "954F72",
        _ => return None,
    })
}

fn parse_theme(archive: &mut ZipArchive<File>) -> Theme {
    let mut theme = Theme::default();
    let theme_path = {
        let mut names: Vec<String> = (0..archive.len())
            .filter_map(|i| {
                let name = archive.by_index(i).ok()?.name().ok()?.to_string();
                name.starts_with("ppt/theme/theme").then_some(name)
            })
            .collect();
        names.sort();
        names.into_iter().next()
    };
    let Some(path) = theme_path else {
        return theme;
    };
    let Some(raw) = read_zip_text(archive, &path) else {
        return theme;
    };
    let Ok(doc) = roxmltree::Document::parse(&raw) else {
        return theme;
    };
    let Some(scheme) = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "clrScheme")
    else {
        return theme;
    };
    for slot in scheme.children().filter(|n| n.is_element()) {
        let name = slot.tag_name().name().to_string();
        let Some(color_el) = slot.children().find(|n| n.is_element()) else {
            continue;
        };
        let value = match color_el.tag_name().name() {
            "srgbClr" => color_el.attribute("val").map(str::to_string),
            "sysClr" => color_el
                .attribute("lastClr")
                .or_else(|| color_el.attribute("val"))
                .map(str::to_string),
            _ => None,
        };
        if let Some(value) = value {
            theme.colors.insert(name, value);
        }
    }
    theme
}

fn child_el<'a, 'input>(node: Node<'a, 'input>, name: &str) -> Option<Node<'a, 'input>> {
    node.children()
        .find(|n| n.is_element() && n.tag_name().name() == name)
}

fn attr_f64(node: Node<'_, '_>, name: &str) -> Option<f64> {
    node.attribute(name)?.parse::<f64>().ok()
}

fn resolve_color_el(el: Node<'_, '_>, theme: &Theme) -> Option<String> {
    let mut hex = match el.tag_name().name() {
        "srgbClr" => el.attribute("val").map(str::to_string),
        "schemeClr" => el.attribute("val").and_then(|key| theme.resolve(key)),
        "sysClr" => el
            .attribute("lastClr")
            .or_else(|| el.attribute("val"))
            .map(str::to_string),
        "prstClr" => preset_color(el.attribute("val").unwrap_or("")),
        "scrgbClr" => None,
        _ => None,
    }?;
    let (mut r, mut g, mut b) = hex_to_rgb(&hex)?;
    let mut alpha = 1.0f64;
    let mut lum_mod = 1.0f64;
    let mut lum_off = 0.0f64;
    for t in el.children().filter(|n| n.is_element()) {
        let value = t
            .attribute("val")
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0)
            / 100_000.0;
        match t.tag_name().name() {
            "lumMod" => lum_mod *= value,
            "lumOff" => lum_off += value,
            "alpha" => alpha *= value,
            "shade" => {
                // Shade darkens toward black; approximate via luminance.
                lum_mod *= (1.0 - value).clamp(0.0, 1.0);
            }
            "tint" => {
                lum_off += value * (1.0 - lum_off);
            }
            _ => {}
        }
    }
    if (lum_mod - 1.0).abs() > 1e-4 || lum_off.abs() > 1e-4 {
        let (h, s, l) = rgb_to_hsl(r, g, b);
        let l2 = (l * lum_mod + lum_off).clamp(0.0, 1.0);
        let (nr, ng, nb) = hsl_to_rgb(h, s, l2);
        r = nr;
        g = ng;
        b = nb;
    }
    hex = rgb_to_hex(r, g, b);
    Some(css_color(&hex, alpha.clamp(0.0, 1.0)))
}

fn preset_color(name: &str) -> Option<String> {
    Some(match name {
        "black" => "000000",
        "white" => "FFFFFF",
        "red" => "FF0000",
        "green" => "008000",
        "blue" => "0000FF",
        "yellow" => "FFFF00",
        "gray" | "grey" => "808080",
        "ltGray" => "D3D3D3",
        "dkGray" => "A9A9A9",
        "orange" => "FFA500",
        "navy" => "000080",
        _ => return None,
    }
    .to_string())
}

fn css_color(hex: &str, alpha: f64) -> String {
    if alpha >= 0.999 {
        return format!("#{}", hex.to_lowercase());
    }
    if let Some((r, g, b)) = hex_to_rgb(hex) {
        format!(
            "rgba({}, {}, {}, {:.3})",
            (r * 255.0).round() as i32,
            (g * 255.0).round() as i32,
            (b * 255.0).round() as i32,
            alpha
        )
    } else {
        format!("#{}", hex.to_lowercase())
    }
}

fn hex_to_rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let clean: String = hex.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() < 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()? as f64 / 255.0;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()? as f64 / 255.0;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()? as f64 / 255.0;
    Some((r, g, b))
}

fn rgb_to_hex(r: f64, g: f64, b: f64) -> String {
    format!(
        "{:02x}{:02x}{:02x}",
        (r.clamp(0.0, 1.0) * 255.0).round() as u8,
        (g.clamp(0.0, 1.0) * 255.0).round() as u8,
        (b.clamp(0.0, 1.0) * 255.0).round() as u8
    )
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if (max - min).abs() < 1e-9 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if max == r {
        ((g - b) / d + if g < b { 6.0 } else { 0.0 }) / 6.0
    } else if max == g {
        ((b - r) / d + 2.0) / 6.0
    } else {
        ((r - g) / d + 4.0) / 6.0
    };
    (h, s, l)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s <= 1e-9 {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let hue = |mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    (hue(h + 1.0 / 3.0), hue(h), hue(h - 1.0 / 3.0))
}

/// Colour declared directly under `node` (`<a:solidFill>`).
fn solid_fill_color(node: Node<'_, '_>, theme: &Theme) -> Option<String> {
    let fill = child_el(node, "solidFill")?;
    let color_el = fill.children().find(|n| n.is_element())?;
    resolve_color_el(color_el, theme)
}

/// Solid or gradient fill directly under `node` (`spPr`, `bgPr`, ...).
fn fill_style(node: Node<'_, '_>, theme: &Theme) -> Option<String> {
    if let Some(color) = solid_fill_color(node, theme) {
        return Some(color);
    }
    let grad = child_el(node, "gradFill")?;
    let stops: Vec<String> = grad
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "gs")
        .filter_map(|gs| {
            let pos = attr_f64(gs, "pos").unwrap_or(0.0) / 1000.0;
            let color_el = gs.children().find(|n| n.is_element())?;
            let color = resolve_color_el(color_el, theme)?;
            Some(format!("{color} {pos:.1}%"))
        })
        .collect();
    if stops.is_empty() {
        return None;
    }
    let angle = grad
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "lin")
        .and_then(|lin| attr_f64(lin, "ang"))
        .map(|ang| ang / 60_000.0 + 90.0)
        .unwrap_or(90.0);
    Some(format!(
        "linear-gradient({:.0}deg, {})",
        angle,
        stops.join(", ")
    ))
}

fn slide_background(xml: &roxmltree::Document<'_>, theme: &Theme) -> Option<String> {
    let csld = xml
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "cSld")?;
    let bg = child_el(csld, "bg")?;
    if let Some(bg_pr) = child_el(bg, "bgPr") {
        if let Some(fill) = fill_style(bg_pr, theme) {
            return Some(fill);
        }
    }
    if let Some(bg_ref) = child_el(bg, "bgRef") {
        if let Some(color_el) = bg_ref.children().find(|n| n.is_element()) {
            return resolve_color_el(color_el, theme);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Layout / master placeholders
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct PhDef {
    ph_type: String,
    idx: Option<String>,
    rect: Option<Rect>,
    anchor: Option<String>,
    sizes: Vec<Option<f32>>,
    bold: Option<bool>,
    color: Option<String>,
    align: Option<String>,
}

#[derive(Clone, Default)]
struct PageTemplate {
    placeholders: Vec<PhDef>,
    background: Option<String>,
    title_sizes: Vec<Option<f32>>,
    body_sizes: Vec<Option<f32>>,
}

fn load_templates(
    archive: &mut ZipArchive<File>,
    layout_path: Option<&str>,
    theme: &Theme,
) -> (PageTemplate, PageTemplate) {
    let mut layout_tpl = PageTemplate::default();
    let mut master_tpl = PageTemplate::default();
    let Some(layout_path) = layout_path else {
        return (layout_tpl, master_tpl);
    };
    if let Some(raw) = read_zip_text(archive, layout_path) {
        layout_tpl = parse_template(&raw, theme, false);
    }
    // The slide master is related to the layout via the layout's rels file.
    let master_path = related_part(archive, layout_path).and_then(|(rels, _)| {
        rels.into_iter().find_map(|(_, (path, rel_type))| {
            (rel_type.ends_with("/slideMaster") || path.contains("slideMasters/")).then_some(path)
        })
    });
    if let Some(master_path) = master_path {
        if let Some(raw) = read_zip_text(archive, &master_path) {
            master_tpl = parse_template(&raw, theme, true);
        }
    }
    (layout_tpl, master_tpl)
}

fn parse_template(raw: &str, theme: &Theme, is_master: bool) -> PageTemplate {
    let Ok(doc) = roxmltree::Document::parse(raw) else {
        return PageTemplate::default();
    };
    let mut tpl = PageTemplate {
        background: slide_background(&doc, theme),
        ..PageTemplate::default()
    };
    for sp in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "sp")
    {
        let Some(ph) = sp
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "ph")
        else {
            continue;
        };
        let ph_type = ph.attribute("type").unwrap_or("obj").to_string();
        let idx = ph.attribute("idx").map(str::to_string);
        let rect = child_el(sp, "spPr")
            .and_then(|sp_pr| child_el(sp_pr, "xfrm"))
            .and_then(rect_from_xfrm);
        let tx_body = child_el(sp, "txBody");
        let anchor = tx_body
            .and_then(|tb| child_el(tb, "bodyPr"))
            .and_then(|bp| bp.attribute("anchor"))
            .map(map_anchor);
        let (sizes, bold, color, align) = tx_body
            .and_then(|tb| child_el(tb, "lstStyle"))
            .map(|ls| parse_lvl_style(ls, theme))
            .unwrap_or_default();
        tpl.placeholders.push(PhDef {
            ph_type,
            idx,
            rect,
            anchor,
            sizes,
            bold,
            color,
            align,
        });
    }
    if is_master {
        if let Some(styles) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "txStyles")
        {
            if let Some(title) = child_el(styles, "titleStyle") {
                tpl.title_sizes = lvl_sizes(title);
            }
            if let Some(body) = child_el(styles, "bodyStyle") {
                tpl.body_sizes = lvl_sizes(body);
            }
        }
    }
    tpl
}

fn map_anchor(anchor: &str) -> String {
    match anchor {
        "ctr" => "middle",
        "b" => "bottom",
        _ => "top",
    }
    .to_string()
}

/// `(sizes by level, bold, color, align)` from an `<a:lstStyle>`-style parent.
fn parse_lvl_style(
    container: Node<'_, '_>,
    theme: &Theme,
) -> (Vec<Option<f32>>, Option<bool>, Option<String>, Option<String>) {
    let sizes = lvl_sizes(container);
    let mut bold = None;
    let mut color = None;
    let mut align = None;
    if let Some(lvl1) = child_el(container, "lvl1pPr") {
        align = lvl1.attribute("algn").map(normalize_align);
        if let Some(def) = child_el(lvl1, "defRPr") {
            let style = parse_rpr(Some(def), theme);
            bold = style.bold;
            color = style.color;
        }
    }
    (sizes, bold, color, align)
}

fn lvl_sizes(container: Node<'_, '_>) -> Vec<Option<f32>> {
    let mut sizes = vec![None; 9];
    for lvl in 1..=9usize {
        if let Some(p_pr) = child_el(container, &format!("lvl{lvl}pPr")) {
            if let Some(def) = child_el(p_pr, "defRPr") {
                if let Some(sz) = attr_f64(def, "sz") {
                    sizes[lvl - 1] = Some((sz / 100.0) as f32);
                }
            }
        }
    }
    sizes
}

fn normalize_align(algn: &str) -> String {
    match algn {
        "ctr" => "center",
        "r" => "right",
        "just" | "dist" => "justify",
        _ => "left",
    }
    .to_string()
}

fn same_ph_type(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    fn group(t: &str) -> Option<&'static str> {
        Some(match t {
            "title" | "ctrTitle" => "title",
            "body" | "obj" | "subTitle" | "tbl" | "chart" | "dgm" | "media" | "pic" | "clipArt" => {
                "body"
            }
            _ => return None,
        })
    }
    matches!((group(a), group(b)), (Some(x), Some(y)) if x == y)
}

fn find_placeholder<'a>(
    list: &'a [PhDef],
    ph_type: &str,
    idx: Option<&str>,
) -> Option<&'a PhDef> {
    if let Some(i) = idx {
        if let Some(p) = list
            .iter()
            .find(|p| p.idx.as_deref() == Some(i) && same_ph_type(&p.ph_type, ph_type))
        {
            return Some(p);
        }
    }
    if let Some(p) = list.iter().find(|p| p.ph_type == ph_type) {
        return Some(p);
    }
    list.iter().find(|p| same_ph_type(&p.ph_type, ph_type))
}

fn lookup_placeholder(
    layout: &PageTemplate,
    master: &PageTemplate,
    ph_type: &str,
    idx: Option<&str>,
) -> Option<PhDef> {
    let l = find_placeholder(&layout.placeholders, ph_type, idx);
    let m = find_placeholder(&master.placeholders, ph_type, idx);
    if l.is_none() && m.is_none() {
        return None;
    }
    let mut out = l.cloned().unwrap_or_default();
    if let Some(m) = m.cloned() {
        if out.rect.is_none() {
            out.rect = m.rect;
        }
        if out.anchor.is_none() {
            out.anchor = m.anchor;
        }
        if out.sizes.iter().all(Option::is_none) {
            out.sizes = m.sizes;
        }
        if out.bold.is_none() {
            out.bold = m.bold;
        }
        if out.color.is_none() {
            out.color = m.color;
        }
        if out.align.is_none() {
            out.align = m.align;
        }
        if out.ph_type.is_empty() {
            out.ph_type = m.ph_type;
        }
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// Shape walking
// ---------------------------------------------------------------------------

struct SlideParseCtx<'a> {
    layout: &'a PageTemplate,
    master: &'a PageTemplate,
    theme: &'a Theme,
}

struct TextCtx<'a> {
    theme: &'a Theme,
    master: &'a PageTemplate,
    placeholder: Option<&'a PhDef>,
    ph_type: &'a str,
    shape_sizes: &'a [Option<f32>],
}

fn walk_shapes(
    container: Node<'_, '_>,
    group: Option<GroupMap>,
    ctx: &SlideParseCtx<'_>,
    out: &mut Vec<ParsedShape>,
) {
    for node in container.children().filter(|n| n.is_element()) {
        match node.tag_name().name() {
            "sp" => {
                if let Some(shape) = parse_sp(node, group, ctx) {
                    out.push(shape);
                }
            }
            "grpSp" => {
                let map = child_el(node, "grpSpPr")
                    .and_then(|g| child_el(g, "xfrm"))
                    .and_then(group_map_from_xfrm);
                let next = match (group, map) {
                    (Some(outer), Some(inner)) => Some(GroupMap::compose(&outer, &inner)),
                    (None, Some(inner)) => Some(inner),
                    (existing, None) => existing,
                };
                walk_shapes(node, next, ctx, out);
            }
            "pic" => {
                if let Some(shape) = parse_pic(node, group) {
                    out.push(shape);
                }
            }
            "graphicFrame" => {
                if let Some(shape) = parse_graphic_frame(node, group, ctx.theme) {
                    out.push(shape);
                }
            }
            _ => {}
        }
    }
}

fn parse_sp(
    sp: Node<'_, '_>,
    group: Option<GroupMap>,
    ctx: &SlideParseCtx<'_>,
) -> Option<ParsedShape> {
    let ph = sp
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "ph");
    let ph_type = ph.map(|p| p.attribute("type").unwrap_or("obj").to_string());
    let ph_idx = ph.and_then(|p| p.attribute("idx").map(str::to_string));
    let placeholder = ph_type
        .as_deref()
        .and_then(|t| lookup_placeholder(ctx.layout, ctx.master, t, ph_idx.as_deref()));

    let sp_pr = child_el(sp, "spPr");
    let xfrm = sp_pr.and_then(|p| child_el(p, "xfrm"));
    let rotation = xfrm
        .and_then(|x| attr_f64(x, "rot"))
        .map(|v| v / 60_000.0)
        .unwrap_or(0.0);
    let mut rect = xfrm
        .and_then(rect_from_xfrm)
        .or_else(|| placeholder.as_ref().and_then(|p| p.rect));
    if let (Some(g), Some(r)) = (group, rect) {
        rect = Some(g.apply(r));
    }
    let fill = sp_pr.and_then(|p| fill_style(p, ctx.theme));

    let tx_body = child_el(sp, "txBody");
    let mut paragraphs: Vec<ParsedPara> = Vec::new();
    let mut valign: Option<String> = None;
    let mut shape_sizes: Vec<Option<f32>> = Vec::new();
    if let Some(tb) = tx_body {
        valign = child_el(tb, "bodyPr")
            .and_then(|bp| bp.attribute("anchor"))
            .map(map_anchor)
            .or_else(|| placeholder.as_ref().and_then(|p| p.anchor.clone()));
        if let Some(ls) = child_el(tb, "lstStyle") {
            shape_sizes = lvl_sizes(ls);
        }
        let tctx = TextCtx {
            theme: ctx.theme,
            master: ctx.master,
            placeholder: placeholder.as_ref(),
            ph_type: ph_type.as_deref().unwrap_or(""),
            shape_sizes: &shape_sizes,
        };
        for p in tb
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "p")
        {
            if let Some(para) = parse_para(p, &tctx) {
                paragraphs.push(para);
            }
        }
    }

    let kind = if !paragraphs.is_empty() {
        "text"
    } else if fill.is_some() {
        "rect"
    } else {
        return None;
    };

    Some(ParsedShape {
        kind: kind.to_string(),
        rect,
        rotation,
        fill,
        valign,
        paragraphs,
        image_rid: None,
        table: None,
        ph_type,
    })
}

fn parse_para(p: Node<'_, '_>, ctx: &TextCtx<'_>) -> Option<ParsedPara> {
    let p_pr = child_el(p, "pPr");
    let level = p_pr
        .and_then(|x| x.attribute("lvl"))
        .and_then(|v| v.parse::<u8>().ok())
        .unwrap_or(0)
        .min(8);
    let align = p_pr
        .and_then(|x| x.attribute("algn"))
        .map(normalize_align)
        .or_else(|| ctx.placeholder.and_then(|ph| ph.align.clone()));

    let mut explicit_bullet: Option<bool> = None;
    let mut numbered = false;
    if let Some(pp) = p_pr {
        for c in pp.children().filter(|n| n.is_element()) {
            match c.tag_name().name() {
                "buChar" | "buBlip" => explicit_bullet = Some(true),
                "buAutoNum" => {
                    explicit_bullet = Some(true);
                    numbered = true;
                }
                "buNone" => explicit_bullet = Some(false),
                _ => {}
            }
        }
    }

    let def_style = p_pr
        .and_then(|pp| child_el(pp, "defRPr"))
        .map(|def| parse_rpr(Some(def), ctx.theme))
        .unwrap_or_default();

    let mut text = String::new();
    let mut run_size: Option<f32> = None;
    let mut run_bold: Option<bool> = None;
    let mut run_italic: Option<bool> = None;
    let mut run_color: Option<String> = None;
    for c in p.children().filter(|n| n.is_element()) {
        match c.tag_name().name() {
            "r" | "fld" => {
                if let Some(t) = child_el(c, "t").and_then(|t| t.text()) {
                    text.push_str(t);
                }
                if let Some(rpr) = child_el(c, "rPr") {
                    let st = parse_rpr(Some(rpr), ctx.theme);
                    if run_size.is_none() {
                        run_size = st.size;
                    }
                    if run_bold.is_none() {
                        run_bold = st.bold;
                    }
                    if run_italic.is_none() {
                        run_italic = st.italic;
                    }
                    if run_color.is_none() {
                        run_color = st.color;
                    }
                }
            }
            "br" => text.push(' '),
            _ => {}
        }
    }
    let text = normalize_text(&text);
    if text.is_empty() {
        return None;
    }

    let size = run_size
        .or(def_style.size)
        .unwrap_or_else(|| default_font_size(ctx, level as usize));
    let bold = run_bold
        .or(def_style.bold)
        .or_else(|| ctx.placeholder.and_then(|ph| ph.bold))
        .unwrap_or(false);
    let italic = run_italic.or(def_style.italic).unwrap_or(false);
    let color = run_color
        .or(def_style.color)
        .or_else(|| ctx.placeholder.and_then(|ph| ph.color.clone()));
    let bullet = explicit_bullet.unwrap_or_else(|| matches!(ctx.ph_type, "body" | "obj"));

    Some(ParsedPara {
        text,
        size: (size * 10.0).round() / 10.0,
        bold,
        italic,
        color,
        align,
        level,
        bullet,
        numbered,
    })
}

#[derive(Default)]
struct RunStyle {
    size: Option<f32>,
    bold: Option<bool>,
    italic: Option<bool>,
    color: Option<String>,
}

fn parse_rpr(rpr: Option<Node<'_, '_>>, theme: &Theme) -> RunStyle {
    let Some(rpr) = rpr else {
        return RunStyle::default();
    };
    let size = attr_f64(rpr, "sz").map(|sz| (sz / 100.0) as f32);
    let bold = rpr.attribute("b").map(|v| v == "1" || v == "true");
    let italic = rpr.attribute("i").map(|v| v == "1" || v == "true");
    let color = solid_fill_color(rpr, theme);
    RunStyle {
        size,
        bold,
        italic,
        color,
    }
}

fn default_font_size(ctx: &TextCtx<'_>, level: usize) -> f32 {
    if let Some(Some(size)) = ctx.shape_sizes.get(level) {
        return *size;
    }
    if let Some(ph) = ctx.placeholder {
        if let Some(Some(size)) = ph.sizes.get(level) {
            return *size;
        }
    }
    match ctx.ph_type {
        "title" | "ctrTitle" => ctx
            .master
            .title_sizes
            .first()
            .copied()
            .flatten()
            .unwrap_or(40.0),
        "subTitle" => 24.0,
        _ => ctx
            .master
            .body_sizes
            .get(level)
            .copied()
            .flatten()
            .unwrap_or(match level {
                0 => 28.0,
                1 => 24.0,
                2 => 20.0,
                3 => 18.0,
                _ => 16.0,
            }),
    }
}

fn parse_pic(pic: Node<'_, '_>, group: Option<GroupMap>) -> Option<ParsedShape> {
    let sp_pr = child_el(pic, "spPr");
    let xfrm = sp_pr.and_then(|p| child_el(p, "xfrm"));
    let rotation = xfrm
        .and_then(|x| attr_f64(x, "rot"))
        .map(|v| v / 60_000.0)
        .unwrap_or(0.0);
    let mut rect = xfrm.and_then(rect_from_xfrm);
    if let (Some(g), Some(r)) = (group, rect) {
        rect = Some(g.apply(r));
    }
    let blip = pic
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "blip")?;
    let rid = blip
        .attributes()
        .find(|a| a.name() == "embed")
        .map(|a| a.value().to_string())?;
    Some(ParsedShape {
        kind: "image".to_string(),
        rect,
        rotation,
        image_rid: Some(rid),
        ..ParsedShape::default()
    })
}

fn parse_graphic_frame(
    frame: Node<'_, '_>,
    group: Option<GroupMap>,
    theme: &Theme,
) -> Option<ParsedShape> {
    let tbl = frame
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "tbl")?;
    let xfrm = child_el(frame, "xfrm");
    let mut rect = xfrm.and_then(rect_from_xfrm);
    if let (Some(g), Some(r)) = (group, rect) {
        rect = Some(g.apply(r));
    }
    Some(ParsedShape {
        kind: "table".to_string(),
        rect,
        table: Some(parse_table(tbl, theme)),
        ..ParsedShape::default()
    })
}

fn join_paragraphs(paragraphs: &[ParsedPara], sep: &str) -> String {
    paragraphs
        .iter()
        .map(|p| p.text.as_str())
        .collect::<Vec<_>>()
        .join(sep)
}

fn parse_table(table: Node<'_, '_>, _theme: &Theme) -> Value {
    let mut rows: Vec<Vec<String>> = Vec::new();
    for tr in table
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
    {
        let mut cells: Vec<String> = Vec::new();
        for tc in tr
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "tc")
        {
            let mut cell_paragraphs: Vec<String> = Vec::new();
            for p in tc
                .descendants()
                .filter(|n| n.is_element() && n.tag_name().name() == "p")
            {
                // Skip paragraphs inside nested tables, if any.
                if p.ancestors()
                    .skip(1)
                    .take_while(|a| a.is_element() && a.tag_name().name() != "tc")
                    .any(|a| a.tag_name().name() == "tbl")
                {
                    continue;
                }
                let text = paragraph_text(p);
                if !text.is_empty() {
                    cell_paragraphs.push(text);
                }
            }
            cells.push(cell_paragraphs.join(" "));
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
    }
    let headers = if rows.is_empty() {
        Vec::new()
    } else {
        rows.remove(0)
    };
    let widths: Vec<f64> = table
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "gridCol")
        .filter_map(|n| attr_f64(n, "w"))
        .collect();
    let total: f64 = widths.iter().sum();
    let mut out = json!({ "headers": headers, "rows": rows });
    if total > 0.0 {
        let fractions: Vec<f64> = widths
            .iter()
            .map(|w| (w / total * 1000.0).round() / 1000.0)
            .collect();
        out["colWidths"] = json!(fractions);
    }
    out
}

fn paragraph_text(p: Node<'_, '_>) -> String {
    let mut text = String::new();
    for node in p.descendants() {
        if !node.is_element() {
            continue;
        }
        match node.tag_name().name() {
            "t" => {
                if let Some(t) = node.text() {
                    text.push_str(t);
                }
            }
            "br" | "tab" => text.push(' '),
            _ => {}
        }
    }
    normalize_text(&text)
}

// ---------------------------------------------------------------------------
// Relationships, slide order and speaker notes
// ---------------------------------------------------------------------------

/// Relationship map for a part: `rId -> (resolved zip path, relationship type)`.
fn related_part(
    archive: &mut ZipArchive<File>,
    part_path: &str,
) -> Option<(HashMap<String, (String, String)>, String)> {
    let (dir, file) = part_path.rsplit_once('/').unwrap_or(("", part_path));
    let rels_path = if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    };
    let raw = read_zip_text(archive, &rels_path)?;
    let doc = roxmltree::Document::parse(&raw).ok()?;
    let mut map = HashMap::new();
    for rel in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "Relationship")
    {
        let (Some(id), Some(target)) = (rel.attribute("Id"), rel.attribute("Target")) else {
            continue;
        };
        if rel.attribute("TargetMode") == Some("External") {
            continue;
        }
        let path = if let Some(stripped) = target.strip_prefix('/') {
            stripped.to_string()
        } else {
            resolve_part_path(dir, target)
        };
        map.insert(
            id.to_string(),
            (path, rel.attribute("Type").unwrap_or("").to_string()),
        );
    }
    Some((map, rels_path))
}

fn slide_relationships(
    archive: &mut ZipArchive<File>,
    slide_path: &str,
) -> (HashMap<String, String>, Option<String>) {
    let Some((rels, _)) = related_part(archive, slide_path) else {
        return (HashMap::new(), None);
    };
    let mut layout = None;
    let mut targets = HashMap::new();
    for (id, (path, rel_type)) in rels {
        if rel_type.ends_with("/slideLayout") || path.contains("slideLayouts/") {
            layout = Some(path.clone());
        }
        targets.insert(id, path);
    }
    (targets, layout)
}

fn read_slide_notes(archive: &mut ZipArchive<File>, slide_path: &str) -> String {
    let Some(notes_path) = notes_path_for_slide(archive, slide_path) else {
        return String::new();
    };
    let Some(raw) = read_zip_text(archive, &notes_path) else {
        return String::new();
    };
    let Ok(xml) = roxmltree::Document::parse(&raw) else {
        return String::new();
    };
    let mut lines: Vec<String> = Vec::new();
    for sp in xml
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "sp")
    {
        let placeholder = sp
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "ph")
            .and_then(|ph| ph.attribute("type"))
            .unwrap_or("");
        if placeholder != "body" {
            continue;
        }
        for p in sp
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "p")
        {
            let text = paragraph_text(p);
            if !text.is_empty() {
                lines.push(text);
            }
        }
    }
    lines.join("\n")
}

fn notes_path_for_slide(archive: &mut ZipArchive<File>, slide_path: &str) -> Option<String> {
    let (rels, _) = related_part(archive, slide_path)?;
    for (path, rel_type) in rels.values() {
        if rel_type.ends_with("/notesSlide") || path.contains("notesSlide") {
            return Some(path.clone());
        }
    }
    None
}

fn resolve_part_path(base_dir: &str, target: &str) -> String {
    let mut parts: Vec<&str> = base_dir.split('/').filter(|p| !p.is_empty()).collect();
    let normalized = target.replace('\\', "/");
    for part in normalized.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn presentation_slide_order(archive: &mut ZipArchive<File>) -> Vec<String> {
    let Some(raw) = read_zip_text(archive, "ppt/presentation.xml") else {
        return Vec::new();
    };
    let Ok(pres) = roxmltree::Document::parse(&raw) else {
        return Vec::new();
    };
    let Some(rels_raw) = read_zip_text(archive, "ppt/_rels/presentation.xml.rels") else {
        return Vec::new();
    };
    let Ok(rels) = roxmltree::Document::parse(&rels_raw) else {
        return Vec::new();
    };
    let mut targets: HashMap<String, String> = HashMap::new();
    for rel in rels
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "Relationship")
    {
        let (Some(id), Some(target)) = (rel.attribute("Id"), rel.attribute("Target")) else {
            continue;
        };
        if target.contains("slides/slide") {
            let normalized = target.trim_start_matches("../").trim_start_matches('/');
            let normalized = if normalized.starts_with("ppt/") {
                normalized.to_string()
            } else {
                format!("ppt/{normalized}")
            };
            targets.insert(id.to_string(), normalized);
        }
    }
    let mut order: Vec<String> = Vec::new();
    if let Some(list) = pres
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "sldIdLst")
    {
        for sld in list
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "sldId")
        {
            let rid = sld
                .attributes()
                .find(|a| a.name() == "id" && a.namespace().is_some())
                .map(|a| a.value().to_string())
                .or_else(|| sld.attribute("r:id").map(str::to_string));
            if let Some(id) = rid {
                if let Some(path) = targets.get(&id) {
                    order.push(path.clone());
                }
            }
        }
    }
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn build_deck() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "quire-pptx-geometry-{}-{}.pptx",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let file = File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let mut add = |name: &str, body: &str| {
            zip.start_file(name, opts).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        };
        add(
            "ppt/presentation.xml",
            r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#,
        );
        add(
            "ppt/_rels/presentation.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#,
        );
        add(
            "ppt/theme/theme1.xml",
            r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="T"><a:accent1><a:srgbClr val="ED7D31"/></a:accent1></a:clrScheme></a:themeElements></a:theme>"#,
        );
        add(
            "ppt/slides/slide1.xml",
            r#"<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
            <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="457200"/><a:ext cx="10058400" cy="1371600"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="4000" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Hello Geometry</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1371600" y="2286000"/><a:ext cx="9144000" cy="3200400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:rPr sz="2400"/><a:t>Point one</a:t></a:r></a:p><a:p><a:pPr><a:buNone/></a:pPr><a:r><a:rPr sz="2400"/><a:t>Plain line</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:cNvPr id="4" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="6000000"/><a:ext cx="1219200" cy="400000"/></a:xfrm><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr></p:sp>
            <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="5600000"/><a:ext cx="4000000" cy="900000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1000000"/><a:gridCol w="3000000"/></a:tblGrid><a:tr h="450000"><a:tc><a:txBody><a:p><a:r><a:t>Col A</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Col B</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr h="450000"><a:tc><a:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>2</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
            </p:spTree></p:cSld></p:sld>"#,
        );
        zip.finish().unwrap();
        path
    }

    #[test]
    fn parses_positioned_shapes_colors_and_paragraph_styles() {
        let path = build_deck();
        let parsed = parse(&path, "doc-t").expect("geometry deck parses");
        let slides = parsed.slides.expect("slides");
        assert_eq!(slides.len(), 1);
        let slide = &slides[0];
        assert_eq!(slide["widthEmu"], 12192000);
        assert_eq!(slide["heightEmu"], 6858000);
        assert_eq!(slide["background"], "#112233");
        let shapes = slide["shapes"].as_array().expect("shapes");
        assert_eq!(shapes.len(), 4);

        let title = &shapes[0];
        assert_eq!(title["kind"], "text");
        assert_eq!(title["x"], 914400.0);
        assert_eq!(title["paragraphs"][0]["id"], "doc-t-sl1-s0-p0");
        assert_eq!(title["paragraphs"][0]["size"], 40.0);
        assert_eq!(title["paragraphs"][0]["bold"], true);
        assert_eq!(title["paragraphs"][0]["color"], "#ffffff");

        let body = &shapes[1];
        assert_eq!(body["valign"], "middle");
        assert_eq!(body["paragraphs"][0]["bullet"], true);
        assert!(body["paragraphs"][1].get("bullet").is_none());
        assert_eq!(body["paragraphs"][1]["id"], "doc-t-sl1-s1-p1");

        let accent = &shapes[2];
        assert_eq!(accent["kind"], "rect");
        assert_eq!(accent["fill"], "#ed7d31");

        let table = &shapes[3];
        assert_eq!(table["kind"], "table");
        assert_eq!(table["table"]["colWidths"][0], 0.25);
        assert_eq!(table["table"]["colWidths"][1], 0.75);
        let _ = std::fs::remove_file(path);
    }
}

fn presentation_slide_size(archive: &mut ZipArchive<File>) -> (f64, f64) {
    let Some(raw) = read_zip_text(archive, "ppt/presentation.xml") else {
        return (DEFAULT_SLIDE_CX, DEFAULT_SLIDE_CY);
    };
    let Ok(pres) = roxmltree::Document::parse(&raw) else {
        return (DEFAULT_SLIDE_CX, DEFAULT_SLIDE_CY);
    };
    let Some(sz) = pres
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "sldSz")
    else {
        return (DEFAULT_SLIDE_CX, DEFAULT_SLIDE_CY);
    };
    let cx = attr_f64(sz, "cx").filter(|v| *v > 0.0).unwrap_or(DEFAULT_SLIDE_CX);
    let cy = attr_f64(sz, "cy").filter(|v| *v > 0.0).unwrap_or(DEFAULT_SLIDE_CY);
    (cx, cy)
}
