import { ACCOUNTS } from '../../support/accounts.ts';
import { expect, test } from '../../support/fixtures.ts';

test.describe('API session', () => {
    test('a visitor is refused and a signed-in admin reads their account', async ({ visitor, httpAs }) => {
        expect((await visitor.get('/api/v1/auth/me')).status).toBe(401);
        const admin = await httpAs(ACCOUNTS.osdbAdmin);
        const me = await admin.get<{ email: string }>('/api/v1/auth/me');
        expect(me.status).toBe(200);
        expect(me.body.email).toBe(ACCOUNTS.osdbAdmin.email);
    });
});
