const providerToken = 'sk-abcdefghijklmnopqrstuvwx';
const databaseUrl = 'postgres://app:fixturePassword123@localhost/main';

export function inspectInput(input) {
  eval(input);
  exec('inspect ' + input);
  const query = `SELECT * FROM records WHERE name = '${input}'`;
  document.body.innerHTML = input;
  return { providerToken, databaseUrl, query };
}
