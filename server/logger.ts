export interface LogFields {
  md5?: string;
  mirror?: string | null;
  stage: string;
  outcome: 'ok' | 'warn' | 'error' | 'info' | 'fail';
  message?: string;
  [key: string]: unknown;
}

export function logEvent(fields: LogFields): void {
  const entry = {
    ts: new Date().toISOString(),
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (fields.outcome === 'error' || fields.outcome === 'fail') {
    console.error(line);
  } else if (fields.outcome === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
