export function BrandMark({
  className,
  monochrome = false,
}: {
  className?: string;
  monochrome?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M7.5 39C11.5 29.8 19.6 27.6 24.4 36.2L29.1 44.6C30.4 46.9 33.4 47.1 35.1 45L56 18.5"
        stroke="currentColor"
        strokeWidth="7.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="21.5"
        cy="17.5"
        r="4.8"
        fill={monochrome ? "currentColor" : "#FFAD45"}
      />
    </svg>
  );
}
