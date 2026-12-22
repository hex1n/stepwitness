// A node:test reporter: each failed test becomes an annotation of the GitHub Actions run, so its name and its assertion
// can be read without the log. Used beside the spec reporter; it prints nothing when every test passes.
const escape = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export default async function* annotations(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:fail' || data.todo || data.skip) continue;
    const error = data.details?.error, cause = error?.cause ?? error;
    const text = (cause?.stack ?? cause?.message ?? String(cause)).slice(0, 3000);
    yield `::error title=${escape(data.name).replace(/:/g, '%3A').replace(/,/g, '%2C')}::${escape(text)}\n`;
  }
}
