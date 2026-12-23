import RiffTabStaff from "./RiffTabStaff";
import type { AnnotationContent as Content, ChordShape } from "@/lib/annotation-content";

export default function AnnotationContent({ content }: { content: Content }) {
  if (content.kind === "text") return <span className="leading-tight line-clamp-2">{content.text}</span>;
  if (content.kind === "notes") return (
    <div className="flex flex-wrap gap-1.5 font-medium leading-snug" aria-label="Note names">
      {content.groups.map((group, i) => (
        <span className="rounded border border-current/20 px-1 py-0.5" key={i}>{group.join(" ")}</span>
      ))}
    </div>
  );
  if (content.kind === "tab") return (
    <div aria-label="Guitar tab">
      {[0, 2].filter((start) => start < content.riff.bars.length).map((start) => (
        <RiffTabStaff key={start} riff={{ ...content.riff, bars: content.riff.bars.slice(start, start + 2) }}
          stringGap={9} className="block max-w-full h-auto" />
      ))}
    </div>
  );
  return (
    <div className="flex flex-wrap items-start justify-center gap-1" aria-label="Chord diagrams">
      {content.shapes.map((shape, i) => (
        <ChordDiagram key={i} shape={shape} multiple={content.shapes.length > 1} />
      ))}
    </div>
  );
}

function ChordDiagram({ shape, multiple }: { shape: ChordShape; multiple: boolean }) {
  const { name, frets, firstFret, fretCount } = shape;
  const depth = 12;
  const width = multiple ? 110 : 126;
  return (
    <div className="flex shrink-0 flex-col items-center max-w-full">
      {name && <span className="text-xs font-semibold">{name}</span>}
      <svg aria-label={`Chord diagram ${name ? name + " " : ""}${frets.join(" ")}`} role="img" width={width}
        height={(26 + fretCount * depth) * width / 126} className="max-w-full h-auto" viewBox={`0 0 126 ${26 + fretCount * depth}`}>
        {firstFret > 1 && <text x="21" y="24" textAnchor="end" fill="currentColor" fontSize="9">{firstFret}fr</text>}
        {Array.from({ length: fretCount + 1 }, (_, i) => (
          <line key={i} x1="28" x2="108" y1={16 + depth * i} y2={16 + depth * i}
            stroke="currentColor" strokeWidth={i === 0 && firstFret === 1 ? 3 : 1} />
        ))}
        {frets.map((fret, i) => {
          const x = 28 + 16 * i;
          return <g key={i}>
            <line x1={x} x2={x} y1="16" y2={16 + depth * fretCount} stroke="currentColor" />
            {fret === "x" || fret === 0
              ? <text x={x} y="10" textAnchor="middle" fill="currentColor" fontSize="10">{fret === "x" ? "×" : "○"}</text>
              : <circle cx={x} cy={16 + depth * (fret - firstFret + 0.5)} r="4" fill="currentColor" />}
          </g>;
        })}
      </svg>
    </div>
  );
}
