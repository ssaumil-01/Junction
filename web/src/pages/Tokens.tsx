// Dev-only page (/dev/tokens) to review the design system. Not included in production builds.
// Sample content only: these are not real trains.
const STATES = [
  { tone: 'idle', icon: '🕓', head: "Watching. Trains haven't started yet.", line: 'On schedule you have 85 min to change.' },
  { tone: 'ok', icon: '✅', head: 'On track', line: 'About 62 min to change at New Delhi (40–80 min).' },
  { tone: 'tight', icon: '🟡', head: 'Tight but likely OK', line: 'About 18 min to change. Be ready to move quickly.' },
  { tone: 'risk', icon: '⚠️', head: 'At risk', line: 'Only about 6 min to change. Train 1 is 2 h 10 min late.' },
  { tone: 'risk', icon: '❌', head: "You'll probably miss train 2", line: "Train 1 reaches about 25 min after you'd need to. See your options below." },
] as const;

export function Tokens() {
  return (
    <>
      <h1>Design tokens (sample)</h1>
      {STATES.map((s) => (
        <div key={s.head} className="status" data-tone={s.tone} role="status">
          <span className="icon" aria-hidden="true">
            {s.icon}
          </span>
          <h2>{s.head}</h2>
          <p>{s.line}</p>
        </div>
      ))}
      <div className="field">
        <label htmlFor="t1">First train number</label>
        <input id="t1" inputMode="numeric" placeholder="e.g. 12430" aria-describedby="t1-err" />
        <p id="t1-err" className="error">
          Train numbers have 5 digits.
        </p>
      </div>
      <button className="btn btn-main" type="button">
        Find my connection
      </button>
      <button className="btn btn-main" type="button" disabled>
        Find my connection
      </button>
      <button className="btn" type="button">
        Check on NTES
      </button>
      <div className="card">
        <h2>Card</h2>
        <p className="meta">Updated 3 min ago · Source: RailRadar</p>
      </div>
    </>
  );
}
