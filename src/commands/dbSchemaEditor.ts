import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { backupPath } from '../editor/backup';
import { createDbSchema } from '../dbschema/model';
import { handleDbEdit, parseDbMessage } from '../dbschema/messages';
import { dbIriHint } from '../dbschema/iriHint';
import { renderDbHtml } from '../dbschema/webview';
import { atomicDbWrite, saveDatabase } from '../dbschema/workflow';
import { parseRev } from '../rev';
import { locateMainSrc } from './locateProject';
import { offerRegenerate } from './regenerateIri';
import { explicitRevArg } from '../fieldbusview/revPicker';
import { revSelection } from './revSelection';

const saving = new Set<string>();
export function registerDbSchemaEditor(context: vscode.ExtensionContext): void {
 context.subscriptions.push(vscode.commands.registerCommand('irite.editDatabaseSchema', async (arg?: unknown) => {
  try {
   const main = await locateMainSrc(arg);
   if (!main) throw new Error('No project main.src found.');
   const explicit = explicitRevArg(arg);
   const target = (await revSelection.resolve(path.dirname(main), {explicit, interactive:true})).path;
   if (!target) throw new Error('No .rev file found in the project folder.');
   let bytes = fs.readFileSync(target);
   let model = createDbSchema(parseRev(bytes.toString('utf8')));
   let hint = '';
   let unusable = false;
   const key = path.resolve(target).toLowerCase();
   const panel = vscode.window.createWebviewPanel('irite.dbSchemaEditor', 'iRite: Database Schema', vscode.ViewColumn.Active, {enableScripts:true, retainContextWhenHidden:true, localResourceRoots:[]});
   const render = () => { panel.webview.html = renderDbHtml(model, crypto.randomBytes(16).toString('base64'), hint); };
   render();
   panel.webview.onDidReceiveMessage((raw: unknown) => {
    if (saving.has(key) || unusable) return;
    if (raw && typeof raw === 'object' && (raw as {type?: unknown}).type === 'edit') {
     model = handleDbEdit(raw, model, next => { model = next; render(); }, message => { void vscode.window.showWarningMessage(message); });
     return;
    }
    const msg = parseDbMessage(raw, model);
    if (!msg || msg.type !== 'save') return;
    saving.add(key);
    void (async () => {
     let backup = '';
     let wrote = false;
     try {
      const saved = await saveDatabase(bytes, model, {
       read: () => fs.readFileSync(target),
       confirm: async () => (await vscode.window.showWarningMessage(`Save database schema to ${path.basename(target)}?`, {modal:true, detail:'A backup is made first and ConfigHash is recomputed. Verify the result in Revolution and on a test indicator. main.iri is not written by saving: use "iRite: Regenerate main.iri from .rev" afterwards (a backup of main.iri is kept). Renamed, deleted or reordered fields can break existing code.'}, 'Save and keep a backup')) === 'Save and keep a backup',
       backup: () => { backup = backupPath(target, fs.existsSync, new Date()); fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL); },
       noChanges: () => { void vscode.window.showInformationMessage('iRite: No database schema changes to save.'); },
       write: next => {
        const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(16).toString('hex')}.tmp`);
        atomicDbWrite(target, temporary, next, {
         writeTemp: (file, data) => fs.writeFileSync(file, data, {flag:'wx', mode: fs.statSync(target).mode}),
         rename: (from, to) => { wrote = true; fs.renameSync(from, to); },
        });
       },
      });
      if (saved) { bytes = fs.readFileSync(target); model = saved; hint = dbIriHint(saved); render(); offerRegenerate(`iRite: database schema saved. Backup: ${path.basename(backup)}. main.iri is not regenerated yet.`, target); }
     } catch (e) { if (wrote) unusable = true; void vscode.window.showErrorMessage(`iRite: ${e instanceof Error ? e.message : String(e)}${wrote ? ` Backup: ${backup}. Reopen the editor after recovery.` : ''}`); }
     finally { saving.delete(key); }
    })();
   }, undefined, context.subscriptions);
  } catch (e) { void vscode.window.showErrorMessage(`iRite: ${e instanceof Error ? e.message : String(e)}`); }
 }));
}
