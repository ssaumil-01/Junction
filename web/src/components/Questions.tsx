import type { TripChoices } from '../lib/api';
import { useI18n, type Key } from '../lib/i18n';

type Answers = Omit<TripChoices, 'lang'>;
type Group<K extends keyof Answers> = { key: K; q: Key; help?: Key; options: [Answers[K], Key][] };

const GROUPS = [
  { key: 'extraBufferMin', q: 'q_extra', options: [[0, 'extra_0'], [15, 'extra_15'], [30, 'extra_30']] } as Group<'extraBufferMin'>,
  { key: 'linkedPnr', q: 'q_linked', help: 'linked_help', options: [['YES', 'yes'], ['NO', 'no'], ['UNSURE', 'not_sure']] } as Group<'linkedPnr'>,
  { key: 'ticketStatus2', q: 'q_ticket2', options: [['CONFIRMED', 't2_confirmed'], ['RAC_WL', 't2_racwl'], ['UNSURE', 'not_sure']] } as Group<'ticketStatus2'>,
];

/** The three questions about the journey, as chips: asked once at setup (S3), and again when the owner edits (S5). */
export function Questions({ values, onChange, cards }: { values: Answers; onChange: (change: Partial<Answers>) => void; cards?: boolean }) {
  const { t } = useI18n();
  return (
    <>
      {GROUPS.map((g) => (
        <fieldset key={g.key} className={cards ? 'chips card' : 'chips'}>
          <legend>{t(g.q)}</legend>
          {g.help && <p className="hint">{t(g.help)}</p>}
          <div className="chip-row">
            {g.options.map(([value, label]) => (
              <label key={String(value)} className="chip">
                <input type="radio" name={g.key} checked={values[g.key] === value} onChange={() => onChange({ [g.key]: value })} />
                <span>{t(label)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </>
  );
}
