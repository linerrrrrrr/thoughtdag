// Keep the SDK's GitHub flow and credentials in a private home per connection.
// Only an opaque registration, the SDK identity and a display handle enter our index.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { apiConnectionModelId, chatReasoning, planAccountLabel } from './api-model-sources.mjs';
import { credentialRoot, PlanError, planErrorCode } from './plan-chat-accounts.mjs';

const require = createRequire(import.meta.url);
const deviceUrl = 'https://github.com/login/device';

function hasBundle() {
  try {
    require.resolve('@microsoft/copilot-sdk');
    const os = process.platform === 'linux' && !process.report?.getReport().header.glibcVersionRuntime ? 'linuxmusl' : process.platform;
    require.resolve(`@microsoft/copilot-sdk-${os}-${process.arch}/package.json`);
    return true;
  } catch { return false; }
}

export function copilotClient(home, config) {
  const { CopilotClient, RuntimeConnection } = require('@microsoft/copilot-sdk');
  // No inherited service keys, gh login, extension paths or runtime overrides.
  const allowed = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TMP|TEMP|TMPDIR|LANG|LC_ALL|USER|USERNAME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    GH_CONFIG_DIR: path.join(home, 'gh'), COPILOT_TELEMETRY_DISABLED: 'true',
  });
  return new CopilotClient({
    mode: 'coding-agent', github: { useLoggedInUser: true },
    runtime: RuntimeConnection.forSpawnedStdio({ baseDirectory: config, workingDirectory: home, env }),
  });
}

export function createCopilotAccounts({ installation, directory = installation && path.join(credentialRoot(installation), 'copilot'),
  createClient = copilotClient, available = !!directory && hasBundle() } = {}) {
  const attempts = new Map();
  const index = directory && path.join(directory, 'profiles.json');
  const connecting = new Set();
  const read = async () => {
    if (!directory) return [];
    try { return JSON.parse(await readFile(index, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
  };

  async function update(change) {
    const release = await lockfile.lock(directory, { retries: { retries: 30, minTimeout: 50, maxTimeout: 200 } });
    const temp = index + '.' + randomUUID();
    try {
      const profiles = await read();
      const result = change(profiles);
      await writeFile(temp, JSON.stringify(profiles), { flag: 'wx', mode: 0o600 });
      await rename(temp, index);
      return result;
    } finally {
      await unlink(temp).catch(() => {});
      await release();
    }
  }

  async function open(key) {
    if (!available || !/^[0-9a-f-]{36}$/.test(key)) throw new PlanError('unavailable');
    const home = path.join(directory, key);
    const config = path.join(home, 'runtime');
    await mkdir(config, { recursive: true, mode: 0o700 });
    const client = createClient(home, config);
    try { await client.start(); }
    catch (error) { await client.stop().catch(() => {}); throw error; }
    return client;
  }

  async function start(id) {
    if (!available) throw new PlanError('unavailable');
    if (connecting.has(id)) throw new PlanError('busy');
    connecting.add(id);
    let client;
    try {
      const saved = id && (await read()).find(item => item.id === id);
      if (id && !saved) throw new PlanError('identity');
      const key = saved?.key ?? randomUUID();
      client = await open(key);
      const auth = client.rpc.account.authenticate;
      const flow = await auth.begin({ kind: 'gitHub', method: 'device-code' });
      const first = await auth.advance(flow);
      if (first.kind !== 'device-code' || first.verificationUri !== deviceUrl || !first.userCode) {
        await auth.cancel(flow).catch(() => {});
        throw new PlanError('unsupported');
      }
      const ticket = 'copilot-' + randomUUID();
      const attempt = { id, result: { status: 'waiting' } };
      attempts.set(ticket, attempt);
      const end = result => {
        if (attempt.result.status !== 'waiting') return;
        clearTimeout(timer);
        attempt.result = result;
        setTimeout(() => attempts.delete(ticket), 60000).unref?.();
      };
      attempt.cancel = (error = 'cancelled') => {
        if (attempt.result.status !== 'waiting' || attempt.finishing) return;
        end({ status: 'failed', error });
        void auth.cancel(flow).catch(() => {});
      };
      const timer = setTimeout(() => attempt.cancel('expired'), Math.min(first.expiresIn || 900, 900) * 1000);
      timer.unref?.();
      void (async () => {
        let newIdentity;
        try {
          const step = await auth.advance(flow);
          if (step.kind === 'plaintext-consent-required') {
            await auth.advance({ ...flow, allowPlaintext: false });
            throw new PlanError('permission');
          }
          if (step.kind !== 'completed') throw new PlanError(step.reason === 'cancelled' ? 'cancelled' : 'denied');
          const { accountId, login } = step.account;
          newIdentity = accountId;
          if (attempt.result.status !== 'waiting') return;
          if (!accountId || !login || (saved && saved.accountId !== accountId)) throw new PlanError('identity');
          attempt.finishing = true;
          const registered = await update(profiles => {
            const row = profiles.find(item => item.id === id);
            if (saved && (!row || row.revision !== saved.revision)) throw new PlanError('identity');
            const profile = row ?? { id: 'copilot_' + (profiles.length + 1) + '_' + randomUUID(), key, accountId };
            Object.assign(profile, { login, connected: true, revision: randomUUID() });
            if (!row) profiles.push(profile);
            return profile.id;
          });
          newIdentity = undefined;
          end({ status: 'connected', id: registered });
        } catch (error) { end({ status: 'failed', error: planErrorCode(error) }); }
        finally {
          // The SDK can complete just as the user cancels, or before a failed
          // registration. Never leave an unregistered credential behind or
          // revoke a still-active login on a failed reauthorization.
          if (newIdentity) {
            const keep = saved?.accountId === newIdentity && (await read().catch(() => [saved]))
              .some(row => row.id === id && row.connected);
            if (!keep) await client.rpc.account.logout({ accountId: newIdentity }).catch(() => {});
          }
          connecting.delete(id);
          await client.stop().catch(() => {});
        }
      })();
      return { ticket, url: deviceUrl, userCode: first.userCode };
    } catch (error) {
      connecting.delete(id);
      await client?.stop().catch(() => {});
      throw error;
    }
  }

  async function withClient(id, action) {
    const saved = (await read()).find(item => item.id === id);
    if (!saved?.connected) throw new PlanError('reauthorize');
    const client = await open(saved.key);
    try {
      const accounts = await client.rpc.account.list();
      const profile = accounts.find(item => item.accountId === saved.accountId);
      if (!profile || profile.health === 'unavailable' || profile.health === 'error') throw new PlanError('reauthorize');
      const valid = async () => {
        if (!(await read()).some(item => item.id === id && item.connected && item.revision === saved.revision)) {
          throw new PlanError('reauthorize');
        }
      };
      await valid();
      return await action(client, saved.accountId, valid);
    } finally { await client.stop().catch(() => {}); }
  }

  async function catalog() {
    const profiles = await read();
    const accounts = profiles.map(({ id, login, connected }) => ({ id, handle: '@' + login, connected }));
    const groups = await Promise.all(accounts.map(async profile => {
      if (!profile.connected) return [];
      try {
        return await withClient(profile.id, async client => {
          const list = await client.listModels();
          const supported = list.filter(m => m.id && m.policy?.state !== 'disabled');
          if (!supported.length) throw new PlanError('model');
          return supported.map(m => ({
            id: apiConnectionModelId(profile.id, m.id), sourceId: profile.id, modelId: m.id,
            name: m.name || m.id, provider: planAccountLabel(profile.id), vision: !!m.capabilities?.supports?.vision,
            ...chatReasoning(m),
          }));
        });
      } catch (error) {
        profile.error = planErrorCode(error);
        return [];
      }
    }));
    return { accounts, models: groups.flat() };
  }

  async function signOut(id, onCleared) {
    for (const attempt of attempts.values()) if (attempt.id === id) attempt.cancel();
    const saved = await update(profiles => {
      const row = profiles.find(item => item.id === id);
      if (!row) throw new PlanError('identity');
      Object.assign(row, { connected: false, revision: randomUUID() });
      return row;
    });
    onCleared?.(id);
    let client;
    try {
      client = await open(saved.key);
      await client.rpc.account.logout({ accountId: saved.accountId });
      return { revoked: true };
    } catch { return { revoked: false }; }
    finally { await client?.stop().catch(() => {}); }
  }

  return {
    available, start, signOut, withClient, catalog,
    poll(ticket, cancel = false) {
      const attempt = attempts.get(ticket);
      if (cancel) attempt?.cancel();
      const result = attempt?.result ?? { status: 'failed', error: 'expired' };
      if (!cancel && result.status !== 'waiting') attempts.delete(ticket);
      return result;
    },
    close() { for (const attempt of attempts.values()) attempt.cancel(); },
  };
}
