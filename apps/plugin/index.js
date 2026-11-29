/**
 * Plugin entry. PluginHost runs it on install and on every host restart
 * (docs: Plugin Principles). Order follows "Your First Plugin": register the
 * component, init, then buttons, then listeners.
 * @format
 */
import {AppRegistry, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {userMessage} from './src/core/errors';
import {runDone} from './src/device/actions';
import {showView, toast} from './src/device/sdk';
import {requestView} from './src/ui/viewState';

// Ids must stay stable across versions; the host tells buttons apart by them.
const BUTTON_INKLOOP = 100;
const BUTTON_DONE = 101;

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();

const icon = asset => Image.resolveAssetSource(asset).uri;

// Toolbar (type 1) in both apps: opens the plugin screen and starts a Fetch.
PluginManager.registerButton(1, ['NOTE', 'DOC'], {
  id: BUTTON_INKLOOP,
  name: 'inkloop',
  icon: icon(require('./assets/fetch.png')),
  showType: 1,
});

// Toolbar in DOC only: no screen (showType 0), feedback by toast, so the page
// stays in view. Errors open the plugin screen so they can be read.
PluginManager.registerButton(1, ['DOC'], {
  id: BUTTON_DONE,
  name: 'Done',
  icon: icon(require('./assets/done.png')),
  showType: 0,
});

// The gear next to the plugin in Settings > Apps > Plugins.
PluginManager.registerConfigButton();

let doneBusy = false;

async function onDone() {
  if (doneBusy) {
    return;
  }
  doneBusy = true;
  toast('inkloop: sending your ink…');
  try {
    const out = await runDone(() => undefined);
    toast(out.message, true);
  } catch (e) {
    const msg = userMessage(e);
    toast(msg, true);
    requestView('notice', `Done did not go through. ${msg}`);
    await showView();
  } finally {
    doneBusy = false;
  }
}

PluginManager.registerButtonListener({
  onButtonPress(event) {
    if (event.id === BUTTON_DONE) {
      onDone();
    } else if (event.id === BUTTON_INKLOOP) {
      requestView('fetch');
    }
  },
});

PluginManager.registerConfigButtonListener({
  onClick() {
    requestView('home');
    showView();
  },
});
