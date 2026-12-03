import * as vscode from "vscode";
import { checkRevolutionInstalled, registerEngineCommands } from "./commands/engine";
import { registerPreviewCommands } from "./commands/previewScreens";
import { registerScreenEditor } from "./commands/screenEditor";
import { registerErdCommands } from "./commands/erd";
import { registerFieldbusCommand } from "./commands/fieldbus";
import { registerSfcCommands } from "./commands/sfc";
import { registerCallMapCommands } from "./commands/callMap";
import { registerDocsCommands } from "./commands/docs";
import { registerDbAccess } from "./commands/dbAccess";
import { registerRevSelection } from "./commands/revSelection";
import { registerRegenerateIri } from "./commands/regenerateIri";
import { registerLmTools } from "./commands/lmTools";
import { registerFirmwareImages, sweepFirmwareCacheOnActivation } from "./commands/firmwareImages";

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel("iRite Information");
  context.subscriptions.push(channel);

  checkRevolutionInstalled();
  registerRevSelection(context);
  registerEngineCommands(context, channel);
  registerPreviewCommands(context);
  registerScreenEditor(context);
  registerErdCommands(context);
  registerFieldbusCommand(context);
  registerSfcCommands(context);
  registerCallMapCommands(context);
  registerDocsCommands(context);
  registerDbAccess(context);
  registerRegenerateIri(context);
  registerFirmwareImages(context);
  sweepFirmwareCacheOnActivation(context);
  registerLmTools(context);
}

export function deactivate(): void {
  // Nothing to release beyond context.subscriptions.
}
