// Playwright's Electron loader forces --password-store=basic. Undo that test-only
// override before ready so Linux acceptance exercises the real provisioned keyring.
const { app } = require('electron');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
app.commandLine.removeSwitch('password-store');
app.commandLine.removeSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
void import(pathToFileURL(resolve('out/main/index.js')));
