import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {maskToken, type PluginConfig} from './src/core/config';
import {userMessage} from './src/core/errors';
import {basename} from './src/core/filename';
import {canSaveFiles, loadConfig, runFetch} from './src/device/actions';
import {closeView, openInReader} from './src/device/sdk';
import {currentView, onViewRequest, type ViewRequest} from './src/ui/viewState';

let lastHandledSeq = -1;

/**
 * The plugin's own screen: Fetch, its result, and the settings it read.
 * E-ink rules: black on white, big targets, no animation, no pressed-state
 * flashing, and text status instead of spinners so the panel redraws rarely.
 */
function App(): React.JSX.Element {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [config, setConfig] = useState<PluginConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const refreshConfig = useCallback(async () => {
    try {
      setConfig(await loadConfig());
      setConfigError(null);
    } catch (e) {
      setConfig(null);
      setConfigError(userMessage(e));
    }
  }, []);

  const doFetch = useCallback(async () => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setSaved([]);
    setStatus('Starting…');
    try {
      const out = await runFetch(setStatus);
      setSaved(out.saved);
      setStatus(out.summary);
    } catch (e) {
      setStatus(userMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const handle = (r: ViewRequest) => {
      // The view may remount when reopened; never replay a request twice.
      if (r.seq === lastHandledSeq) {
        return;
      }
      lastHandledSeq = r.seq;
      if (r.mode === 'fetch') {
        doFetch();
      } else if (r.mode === 'notice') {
        setSaved([]);
        setStatus(r.notice);
      }
      refreshConfig();
    };
    handle(currentView());
    return onViewRequest(handle);
  }, [doFetch, refreshConfig]);

  const open = async (path: string) => {
    try {
      await openInReader(path);
      await closeView();
    } catch (e) {
      setStatus(userMessage(e));
    }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>inkloop</Text>
        <Button label="Close" onPress={() => closeView()} />
      </View>

      <Button label={busy ? 'Fetching…' : 'Fetch new documents'} onPress={doFetch} disabled={busy} wide />

      {status ? <Text style={styles.status}>{status}</Text> : null}

      {saved.map(p => (
        <View key={p} style={styles.row}>
          <Text style={styles.body}>{basename(p)}</Text>
          <Button label="Open" onPress={() => open(p)} />
        </View>
      ))}

      <Text style={styles.section}>Settings</Text>
      {config ? (
        <>
          <Text style={styles.body}>Hub: {config.hubUrl}</Text>
          <Text style={styles.body}>Token: {maskToken(config.token)}</Text>
          <Text style={styles.body}>Folder: {config.folder}</Text>
        </>
      ) : (
        <Text style={styles.body}>{configError ?? 'Reading MyStyle/inkloop.json…'}</Text>
      )}
      <Text style={styles.body}>
        {canSaveFiles() ? 'This build can save documents.' : 'This build cannot save files: Fetch is off, Done works.'}
      </Text>
      <Button label="Read settings again" onPress={refreshConfig} />

      <Text style={styles.help}>
        Settings come from MyStyle/inkloop.json: {'{"hub_url": "https://…", "token": "ilk_…"}'}.{'\n'}
        To send your ink: open an inkloop document and tap the inkloop Done button in the toolbar. If it says there is no
        ink yet, close the document, open it again and tap Done.
      </Text>
    </ScrollView>
  );
}

function Button({label, onPress, disabled, wide}: {label: string; onPress: () => void; disabled?: boolean; wide?: boolean}) {
  return (
    <Pressable style={[styles.button, wide && styles.wide, disabled && styles.disabled]} onPress={onPress} disabled={disabled}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#ffffff'},
  content: {padding: 40, gap: 24},
  headerRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  title: {fontSize: 44, fontWeight: '700', color: '#000000'},
  section: {fontSize: 30, fontWeight: '700', color: '#000000', marginTop: 24},
  body: {fontSize: 26, color: '#000000', flexShrink: 1},
  help: {fontSize: 24, color: '#000000', marginTop: 24, lineHeight: 36},
  status: {fontSize: 28, color: '#000000', borderWidth: 3, borderColor: '#000000', padding: 24, lineHeight: 40},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 24},
  button: {
    minHeight: 96,
    minWidth: 160,
    borderWidth: 3,
    borderColor: '#000000',
    paddingHorizontal: 32,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  wide: {alignSelf: 'stretch', minHeight: 128},
  disabled: {borderStyle: 'dashed'},
  buttonText: {fontSize: 30, fontWeight: '700', color: '#000000'},
});

export default App;
