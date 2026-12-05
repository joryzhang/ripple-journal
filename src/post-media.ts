const mediaPath = /^\/media\/[a-f0-9]{48}\.webp$/

export function postMediaPath(value: string, publicOrigin: string): string {
  if (!/^(?:https?:)?\/\//i.test(value)) return value
  try {
    const url = new URL(value, location.origin)
    if (
      !url.username &&
      !url.password &&
      (url.origin === publicOrigin || url.origin === location.origin) &&
      mediaPath.test(url.pathname)
    )
      return url.pathname + url.search + url.hash
  } catch {
    // Format and safety checks are handled by the image renderer.
  }
  return value
}
