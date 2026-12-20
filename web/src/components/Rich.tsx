import { Fragment } from 'react';

/** Text with its **important words** in bold. Only our own strings use it, never data from outside. */
export function Rich({ text }: { text: string }) {
  return <>{text.split('**').map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : <Fragment key={i}>{s}</Fragment>))}</>;
}
