type ElTechWordmarkProps = {
  /** Use the white variant on dark surfaces such as the workspace sidebar. */
  onDark?: boolean;
  className?: string;
};

export function ElTechWordmark({ onDark = false, className }: ElTechWordmarkProps) {
  const classes = ["eltech-wordmark", onDark ? "eltech-wordmark--on-dark" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <img
      className={classes}
      src="/brand/eltech-wordmark.svg"
      alt="ElTech"
      width={88}
      height={19}
      decoding="async"
      draggable={false}
    />
  );
}
