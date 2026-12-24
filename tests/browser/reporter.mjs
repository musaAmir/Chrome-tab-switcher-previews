// Shows test results as annotations on the pull request.
const escape = (text) =>
  String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export default async function* reporter(source) {
  const passed = [];
  let failed = 0;
  for await (const { type, data } of source) {
    if (data?.details?.type === 'suite' || !['test:pass', 'test:fail'].includes(type)) continue;
    if (type === 'test:pass') {
      passed.push(data.name);
    } else {
      failed += 1;
      const error = data.details.error?.cause ?? data.details.error;
      yield `::error title=${escape(data.name).replace(/[:,]/g, ' ')}::${escape(error?.stack ?? error)}\n`;
    }
  }
  yield `::notice title=Browser tests::${escape(`${passed.length} passed, ${failed} failed\n${passed.join('\n')}`)}\n`;
}
