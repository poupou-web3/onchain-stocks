import { issuerLogo } from '~/lib/issuers'
import { Monogram } from '~/components/ui/primitives'

/** The issuer's official logo on a white tile, as in the design; a monogram until a file exists. */
export function IssuerLogo({ id, name, size = 32 }: { id: string; name: string; size?: number }) {
  const src = issuerLogo(id)
  if (!src) return <Monogram text={name.slice(0, 2).toUpperCase()} size={size} />
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      className="shrink-0 bg-white object-contain"
      style={{ width: size, height: size, borderRadius: size >= 44 ? 12 : 8 }}
    />
  )
}
