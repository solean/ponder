import { useEffect, useState } from "react";

type CardImageProps = {
  src?: string;
  /** Shown in place of the image when it can't load. */
  name: string;
  /** Empty when the surrounding element already names the card. */
  alt: string;
  loading?: "lazy" | "eager";
  decoding?: "async" | "sync";
};

/**
 * A full card image from Scryfall. If it can't load, a panel naming the card
 * takes its place, so both need the same box in CSS. The image is requested
 * again when the connection returns or the window regains focus, and the panel
 * stays until it arrives.
 */
export function CardImage(props: CardImageProps) {
  return <CardImageView key={props.src} {...props} />;
}

function CardImageView({ src, name, alt, loading, decoding }: CardImageProps) {
  const [failed, setFailed] = useState(!src);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!src || !failed) return;
    const retry = () => setAttempt((current) => current + 1);
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, [src, failed]);

  return (
    <>
      {failed ? (
        <span className="card-image-fallback" {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}>
          <strong>{name}</strong>
          <span>Image unavailable</span>
        </span>
      ) : null}
      {src ? (
        <img
          // Browsers won't repeat a failed request for the same element and URL.
          key={attempt}
          src={src}
          alt={alt}
          // A hidden image never counts as near the viewport, so a lazy one wouldn't load.
          loading={failed ? "eager" : loading}
          decoding={decoding}
          style={failed ? { display: "none" } : undefined}
          onLoad={() => setFailed(false)}
          onError={() => setFailed(true)}
        />
      ) : null}
    </>
  );
}
