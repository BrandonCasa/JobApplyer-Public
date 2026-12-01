import { existsSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { type Command, commandSchema, type Snapshot, sessionSchema } from '../shared/contracts';
import { AccountService } from './accounts/service';
import { acquireDataWriter } from './data-writer';
import { Documents, runProcess } from './documents';
import { Engine } from './engine';
import { listProviderModels } from './generation-providers';
import { JevDecision } from './jev';
import { loadKnowledge } from './knowledge';
import { authorizeMailbox } from './mailbox/oauth';
import { GmailMailbox, OutlookMailbox } from './mailbox/providers';
import { EncryptedMailTokenVault } from './mailbox-token-vault';
import { LocalModel } from './model';
import { PydollBrowsers } from './pydoll-browsers';
import { SecretVault } from './secret-vault';
import { Store } from './store';
import { TransitionService } from './transition-service';

const root = app.isPackaged
  ? process.resourcesPath
  : resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const data =
  process.env.JOBAPPLYER_TEST === '1' && process.env.JOBAPPLYER_DATA_DIR
    ? process.env.JOBAPPLYER_DATA_DIR
    : join(app.getPath('appData'), 'JobApplyer Public');
mkdirSync(data, { recursive: true });
app.setPath('userData', data);
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) app.quit();
else
  void app
    .whenReady()
    .then(async () => {
      const writer = acquireDataWriter(data);
      app.once('will-quit', () => writer.close());
      const store = new Store(join(data, 'jobapplyer.sqlite'), await loadKnowledge(root));
      const browsers = new PydollBrowsers(root, data, app.isPackaged, store.settings().pythonPath);
      const documents = new Documents(root, data, app.isPackaged);
      const vault = new SecretVault(join(data, 'secrets.json'));
      const mailTokens = new EncryptedMailTokenVault(vault);
      const jev = new JevDecision(
        () => vault.get('jev'),
        () => store.settings().jevModel,
      );
      const model = new LocalModel(vault, jev);
      const accounts = new AccountService(store, vault);
      let diagnostics: string[] = [];
      let availableModels: string[] = [];
      const window = new BrowserWindow({
        title: 'JobApplyer',
        show: true,
        width: 1480,
        height: 980,
        minWidth: 1060,
        minHeight: 720,
        backgroundColor: '#f5f6f8',
        autoHideMenuBar: true,
        webPreferences: {
          preload: join(
            root,
            app.isPackaged ? 'app.asar/out/preload/index.cjs' : 'out/preload/index.cjs',
          ),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      const snapshot = (): Snapshot => ({
        pendingDiscoveryEffects: store
          .discoveryEffects()
          .filter((entry) => ['recorded', 'dispatched', 'uncertain'].includes(entry.state))
          .map(({ id, url }) => ({ id, url })),
        linkedInSession: browsers.linkedInSession,
        jobs: store.jobs(),
        events: store.events(),
        settings: store.settings(),
        configuredSecrets: vault.names(),
        availableModels,
        knowledge: store.knowledge(),
        running: engine.running,
        phase: engine.phase,
        diagnostics,
        submissionUsage: store.submissionUsage(),
      });
      const changed = () => {
        if (!window.isDestroyed()) window.webContents.send('state', snapshot());
      };
      const mailboxFor = (_recipient: string) => {
        const settings = store.settings();
        if (
          settings.verificationMailbox === 'gmail' &&
          vault.names().includes('gmail_oauth') &&
          settings.gmailClientId
        )
          return new GmailMailbox(
            {
              clientId: settings.gmailClientId,
              clientSecret: vault.get('gmail_client_secret') ?? undefined,
            },
            mailTokens,
          );
        if (
          settings.verificationMailbox === 'outlook' &&
          vault.names().includes('outlook_oauth') &&
          settings.outlookClientId
        )
          return new OutlookMailbox({ clientId: settings.outlookClientId }, mailTokens);
        return null;
      };
      const engine = new Engine(
        store,
        browsers,
        model,
        documents,
        changed,
        jev,
        accounts,
        mailboxFor,
      );
      const transitions = new TransitionService(store, browsers, documents, engine);
      await browsers.trackSessions(changed);
      const trusted = (event: Electron.IpcMainInvokeEvent) => {
        if (
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame
        )
          throw new Error('Untrusted IPC sender');
      };
      ipcMain.handle('snapshot', (event) => {
        trusted(event);
        return snapshot();
      });
      ipcMain.handle('preview', async (event, input: unknown) => {
        trusted(event);
        return browsers.preview(sessionSchema.parse(input));
      });
      async function browserCommand(command: Extract<Command, { type: 'browser' }>) {
        switch (command.action) {
          case 'external_mail':
            if (command.session !== 'mail')
              throw new Error('External access is limited to the manual Gmail session');
            await shell.openExternal('https://mail.google.com/');
            return;
          case 'login':
            if (engine.running) throw new Error('Pause automation before navigating to login');
            if (command.session === 'application' && store.config('activeApplication'))
              throw new Error(
                'An employer application owns this session. Use Open browser to sign in without replacing the form.',
              );
            if (command.session === 'discovery') store.requireResolvedDiscovery();
            await browsers.login(command.session);
            return;
          case 'show':
            browsers.show(command.session);
            return;
          case 'hide':
            browsers.hide(command.session);
            return;
        }
      }
      async function mailboxCommand(command: Extract<Command, { type: 'mailbox' }>) {
        if (command.action === 'disconnect') await mailTokens.remove(command.provider);
        else {
          const settings = store.settings();
          const clientId =
            command.provider === 'gmail' ? settings.gmailClientId : settings.outlookClientId;
          const clientSecret =
            command.provider === 'gmail'
              ? (vault.get('gmail_client_secret') ?? undefined)
              : undefined;
          const token = await authorizeMailbox(
            command.provider,
            { clientId, clientSecret },
            { openExternal: (url) => shell.openExternal(url) },
            AbortSignal.timeout(180000),
          );
          await mailTokens.write(command.provider, token);
        }
      }
      async function openArtifact(command: Extract<Command, { type: 'artifact' }>) {
        const job = store.job(command.id);
        if (!job.artifactDir?.startsWith(join(data, 'applications')))
          throw new Error('No generated artifacts for this job');
        const target =
          command.kind === 'folder'
            ? job.artifactDir
            : join(
                job.artifactDir,
                command.kind === 'resume'
                  ? 'resume.pdf'
                  : command.kind === 'cover'
                    ? 'cover_letter.pdf'
                    : 'resume.tex',
              );
        if (!existsSync(target)) throw new Error('Artifact is missing');
        const error = await shell.openPath(target);
        if (error) throw new Error(error);
      }
      async function checkDocumentRuntime() {
        try {
          await runProcess(
            documents.python(store.settings()),
            ['-I', '-B', '-c', 'import jinja2, pymupdf; print("ready")'],
            AbortSignal.timeout(15000),
          );
          diagnostics.push('Python, Jinja2 and PDF validation ready');
        } catch (error) {
          diagnostics.push(
            store.settings().pythonPath
              ? 'Configured Python could not load the document tools. Clear the Python executable setting to use the automatic runtime.'
              : `Document runtime unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      async function runDiagnostics() {
        diagnostics = [];
        try {
          diagnostics.push(await model.health(store.settings()));
        } catch (error) {
          diagnostics.push(`Inference: ${error instanceof Error ? error.message : String(error)}`);
        }
        diagnostics.push(vault.get('jev') ? 'Jev key configured' : 'Jev key missing');
        await checkDocumentRuntime();
        const tectonic =
          store.settings().tectonicPath ||
          join(root, app.isPackaged ? 'tools/tectonic.exe' : '.tools/tectonic.exe');
        diagnostics.push(
          existsSync(tectonic)
            ? 'Tectonic renderer available'
            : 'Tectonic missing: run scripts/setup.ps1',
        );
        diagnostics.push(`Data is stored locally: ${data}`);
      }
      ipcMain.handle('command', async (event, input: unknown) => {
        trusted(event);
        const command = commandSchema.parse(input);
        if (
          engine.running &&
          ['settings', 'secret', 'mailbox', 'knowledge', 'job', 'answer', 'skip_answer'].includes(
            command.type,
          )
        )
          throw new Error('Pause the workflow before changing its inputs');
        switch (command.type) {
          case 'resolve_discovery':
            await transitions.serialize(async () => {
              store.discoveryEffectState(command.id, 'resolved');
            });
            break;
          case 'settings':
            store.setConfig('settings', JSON.stringify(command.settings));
            availableModels = [];
            break;
          case 'secret':
            vault.set(command.name, command.value);
            break;
          case 'mailbox':
            await mailboxCommand(command);
            break;
          case 'models':
            availableModels = await listProviderModels(
              store.settings(),
              vault,
              AbortSignal.timeout(15000),
            );
            break;
          case 'knowledge':
            store.setConfig('knowledge', command.text);
            await writeFile(join(data, 'knowledge.md'), command.text);
            break;
          case 'add':
            store.add(command.job);
            break;
          case 'run':
            await transitions.serialize(async () => {
              engine.start(command.mode);
            });
            break;
          case 'stop':
            engine.stop();
            break;
          case 'skip_answer':
          case 'answer':
            await transitions.answer(command);
            break;
          case 'job':
            await transitions.job(command);
            break;
          case 'browser':
            await browserCommand(command);
            break;
          case 'artifact':
            await openArtifact(command);
            break;
          case 'diagnostics':
            await runDiagnostics();
            break;
        }
        changed();
        return snapshot();
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      app.on('second-instance', () => {
        if (window.isMinimized()) window.restore();
        window.focus();
      });
      let quitting = false;
      app.on('before-quit', (event) => {
        if (quitting) return;
        event.preventDefault();
        quitting = true;
        void engine.shutdown().finally(async () => {
          await browsers.close();
          store.close();
          app.quit();
        });
      });
      window.on('close', () => app.quit());
      const dev = process.env.JOBAPPLYER_DEV_URL;
      if (dev === 'http://127.0.0.1:5173' && !app.isPackaged) await window.loadURL(dev);
      else
        await window.loadFile(
          join(
            root,
            app.isPackaged ? 'app.asar/out/renderer/index.html' : 'out/renderer/index.html',
          ),
        );
      // Save the current effective profile outside the installation directory for easy editing/backups.
      if (!existsSync(join(data, 'knowledge.md')))
        await writeFile(join(data, 'knowledge.md'), store.knowledge());
      await readFile(join(root, 'templates/fields.json'));
    })
    .catch((error: unknown) => {
      console.error(error);
      app.quit();
    });
