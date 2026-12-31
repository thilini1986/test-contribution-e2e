// LOCAL ONLY: stands in for clicking the magic-link email, which never arrives
// locally (auth-user-api hands it to Customer.io). Unlocks the waiting sign-in
// token(s) in local DynamoDB exactly as auth-user-api's verifyMagicCode does:
// authorization_token_is_locked -> false. The contribution page, which polls
// /users/me every 3 s, then carries on by itself.
//
// Usage (any Node 18+):
//   node ~/code/test/contribution/unlock-magic-link.js someone@example.com
//   node ~/code/test/contribution/unlock-magic-link.js <locked access token>
//
// With an email it unlocks every locked token of that user ("Send the email
// again" makes a new one each time). The token is also in the browser's
// localStorage, pb_contribution_signin:<contributionId> → accessToken.
const path = require('path');

const AUTH_API_DIR = path.join(process.env.HOME, 'code/micro/auth-user-api');
process.chdir(AUTH_API_DIR);
const need = (p) => require(path.join(AUTH_API_DIR, p));
need('node_modules/dotenv').config({ path: path.join(AUTH_API_DIR, '.env') });

const arg = (process.argv[2] || '').trim();
if (!arg) {
  console.error('Usage: node unlock-magic-link.js <email | locked access token>');
  process.exit(1);
}

(async () => {
  // The DynamoDB mapper connects asynchronously when the model is loaded.
  const authModel = need('models/auth/auth_model');
  const Auth = need('models/auth/definitions/auth');
  await new Promise((r) => setTimeout(r, 1500));
  const { mapper } = new Auth();

  const unlock = async (token) => {
    const auth = new Auth();
    auth.authorization = token;
    auth.authorization_type = 'token';
    auth.authorization_token_is_locked = false;
    await authModel.update(auth);
  };

  if (!arg.includes('@')) {
    await unlock(arg);
    console.log('Unlocked that token.');
    process.exit(0);
  }

  const { userFind } = need('services/users_service');
  const { equals } = need('node_modules/@aws/dynamodb-expressions');
  const locked = [];
  for await (const item of mapper.scan(Auth, {
    filter: { type: 'And', conditions: [
      { ...equals(true), subject: 'authorization_token_is_locked' },
      { ...equals('token'), subject: 'authorization_type' },
    ] },
  })) locked.push(item);

  let count = 0;
  for (const item of locked) {
    const user = await userFind(item.user_id).catch(() => null);
    if (user && String(user.email).toLowerCase() === arg.toLowerCase()) {
      await unlock(item.authorization);
      count += 1;
    }
  }
  console.log(count
    ? `Unlocked ${count} sign-in token(s) for ${arg}. The open page carries on within a few seconds.`
    : `No locked sign-in token for ${arg}. Was "Send photos to John" pressed with this email?`);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
