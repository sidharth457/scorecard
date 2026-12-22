import type { Source } from "@/engine/scorecard";
import { SOURCES } from "@/lib/view";

export default function Sources({ of }: { of: Source[] }) {
  const label = `Backed by ${of.map((s) => SOURCES[s].toLowerCase()).join(", ")}`;
  return <span className="sources" role="img" aria-label={label} title={label}>{of.map((s) => <span key={s} className="swatch" data-source={s} />)}</span>;
}

Sources.Key = function Key() {
  return (
    <ul className="key" aria-label="Who put the metric forward">
      {(Object.keys(SOURCES) as Source[]).map((s) => <li key={s}><span className="swatch" data-source={s} />{SOURCES[s]}</li>)}
    </ul>
  );
};
