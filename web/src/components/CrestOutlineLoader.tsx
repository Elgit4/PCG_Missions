import { pcgCrestOutlinePath, pcgCrestViewBox } from "../assets/pcg-crest-outline";

export function CrestOutlineLoader() {
  return (
    <main className="cmi-auth-loading cmi-outline-loading" role="status" aria-live="polite">
      <div className="cmi-loading-brand">
        <svg className="cmi-crest-outline" viewBox={pcgCrestViewBox} role="img" aria-label="PCG Missions crest being drawn">
          <path className="cmi-crest-outline-path" d={pcgCrestOutlinePath} fill="none" pathLength="1" />
        </svg>
        <span className="cmi-loading-name">PCG MISSIONS</span>
      </div>
    </main>
  );
}
