/**
 * `next/image` 桩
 *
 * 上游只在极少处用 Next 的图片组件做资源优化。控制台里直接换成原生 <img>，
 * 保留宽高与样式相关的 props，丢掉 Next 的优化参数。
 */

import type { ImgHTMLAttributes } from "react";

type ImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "width" | "height"> & {
  src: string | { src: string };
  alt: string;
  width?: number | string;
  height?: number | string;
  fill?: boolean;
  priority?: boolean;
  quality?: number;
  sizes?: string;
  loader?: unknown;
  placeholder?: string;
  blurDataURL?: string;
};

export default function Image({
  src,
  alt,
  width,
  height,
  fill,
  priority: _priority,
  quality: _quality,
  loader: _loader,
  placeholder: _placeholder,
  blurDataURL: _blurDataURL,
  style,
  ...rest
}: ImageProps) {
  const resolved = typeof src === "string" ? src : src?.src;
  return (
    <img
      src={resolved}
      alt={alt}
      width={width}
      height={height}
      style={fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style}
      {...rest}
    />
  );
}
