import React, { useEffect, useState } from 'react';
import { getDocumentAsset } from '../api';
import { cn } from '../utils/cn';

const assetCache = new Map<string, string | null>();
const assetInflight = new Map<string, Promise<string | null>>();

function assetNameFromSrc(src: string): string | null {
  return src.startsWith('asset:') ? src.slice('asset:'.length) : null;
}

function loadAsset(docId: string, name: string): Promise<string | null> {
  const key = `${docId}|${name}`;
  const cached = assetCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = assetInflight.get(key);
  if (pending) return pending;
  const request = getDocumentAsset(docId, name)
    .then((url) => {
      assetCache.set(key, url);
      assetInflight.delete(key);
      return url;
    })
    .catch(() => {
      assetCache.set(key, null);
      assetInflight.delete(key);
      return null;
    });
  assetInflight.set(key, request);
  return request;
}

function useAssetSrc(docId: string, src: string): string | null | undefined {
  const name = assetNameFromSrc(src);
  const key = name ? `${docId}|${name}` : '';
  const [resolved, setResolved] = useState<string | null | undefined>(() =>
    name ? assetCache.get(key) : src
  );
  useEffect(() => {
    if (!name) {
      setResolved(src);
      return;
    }
    if (assetCache.has(key)) {
      setResolved(assetCache.get(key));
      return;
    }
    let cancelled = false;
    setResolved(undefined);
    void loadAsset(docId, name).then((url) => {
      if (!cancelled) setResolved(url);
    });
    return () => {
      cancelled = true;
    };
  }, [docId, name, key, src]);
  return name ? resolved : src;
}

interface AssetImageProps {
  docId: string;
  src: string;
  alt?: string;
  className?: string;
  draggable?: boolean;
  loading?: 'lazy' | 'eager';
}

/**
 * Image element that transparently resolves inline images extracted to disk
 * (`asset:<name>`) and leaves ordinary data/remote URLs untouched.
 */
export const AssetImage: React.FC<AssetImageProps> = ({
  docId,
  src,
  alt = '',
  className,
  draggable = false,
  loading = 'lazy',
}) => {
  const resolved = useAssetSrc(docId, src);
  if (resolved === undefined) {
    return (
      <div
        aria-hidden="true"
        className={cn(
          'flex items-center justify-center min-h-[96px] rounded bg-black/[0.04] text-[11px] text-[#9A9488]',
          className
        )}
      >
        Loading image…
      </div>
    );
  }
  if (resolved === null) {
    return null;
  }
  return (
    <img
      src={resolved}
      alt={alt}
      loading={loading}
      decoding="async"
      draggable={draggable}
      className={className}
    />
  );
};
