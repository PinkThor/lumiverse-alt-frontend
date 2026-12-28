import { useEffect, useState } from 'preact/hooks'

interface AvatarProps {
  src?: string | null
  name: string
  size?: number
  className?: string
}

/** Lazily decoded avatar with a static initials fallback. No effects, no animation. */
export function Avatar({ src, name, size = 36, className = '' }: AvatarProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
  return (
    <span
      class={`avatar ${className}`}
      style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.38)}px` }}
      aria-hidden="true"
    >
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <span>{initials || '?'}</span>
      )}
    </span>
  )
}
