import { accounts, openStore, issueCode } from './auth.mjs';

const [command, account] = process.argv.slice(2);
if (
  !accounts.has(account) ||
  !['setup', 'recover', 'revoke'].includes(command)
) {
  console.error('npm run account -- setup|recover|revoke artur|wife');
  process.exitCode = 1;
} else {
  process.umask(0o077);
  const db = openStore();
  try {
    if (command === 'revoke') {
      db.prepare('DELETE FROM sessions WHERE account=?').run(account);
      console.log('Сессии аккаунта завершены.');
    } else
      console.log(
        'Одноразовый код на 30 минут:',
        issueCode(db, account, command === 'recover'),
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
