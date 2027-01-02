// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Completes the Android project that "tauri android init" generates (src-tauri/gen/android, not
// in the repository):
//   - the icons (src-tauri/icons/android),
//   - the print plugin (src-tauri/android/PrintPlugin.kt) and its ProGuard rules,
//   - the permission to record audio (Insert → Audio → Record audio: the web view asks for it),
//   - signing of the release build, if ANDROID_KEYSTORE_FILE is set (with ANDROID_KEYSTORE_PASSWORD,
//     ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD; the values are read by Gradle when it builds,
//     they are not written into the project).
// Usage: npx tauri android init && node tools/android-project.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauri = path.join(root, 'src-tauri');
const app = path.join(tauri, 'gen', 'android', 'app');
if (!fs.existsSync(app)) {
  console.error('src-tauri/gen/android is missing: run "npx tauri android init" first.');
  process.exit(1);
}
const identifier = JSON.parse(fs.readFileSync(path.join(tauri, 'tauri.conf.json'), 'utf8')).identifier;

// icons
fs.cpSync(path.join(tauri, 'icons', 'android'), path.join(app, 'src', 'main', 'res'), { recursive: true });

// print plugin (the package of the app)
const sources = path.join(app, 'src', 'main', 'java', ...identifier.split('.'));
fs.mkdirSync(sources, { recursive: true });
const plugin = fs.readFileSync(path.join(tauri, 'android', 'PrintPlugin.kt'), 'utf8');
if (!plugin.includes(`package ${identifier}\n`)) throw new Error(`PrintPlugin.kt is not in the package ${identifier}`);
fs.writeFileSync(path.join(sources, 'PrintPlugin.kt'), plugin);
fs.copyFileSync(path.join(tauri, 'android', 'proguard-words.pro'), path.join(app, 'proguard-words.pro'));

// recording audio in the web view
export function addAudioPermission(manifest) {
  if (manifest.includes('android.permission.RECORD_AUDIO')) return manifest;
  const out = manifest.replace(/(<manifest[^>]*>\n?)/, '$1    <uses-permission android:name="android.permission.RECORD_AUDIO" />\n' +
    '    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />\n');
  if (out === manifest) throw new Error('AndroidManifest.xml has an unknown form: the audio permission could not be added');
  return out;
}
const manifestFile = path.join(app, 'src', 'main', 'AndroidManifest.xml');
fs.writeFileSync(manifestFile, addAudioPermission(fs.readFileSync(manifestFile, 'utf8')));

// signing
export function addSigning(gradle) {
  if (gradle.includes('signingConfigs.getByName("release")')) return gradle;
  const config = `    signingConfigs {
        create("release") {
            storeFile = file(System.getenv("ANDROID_KEYSTORE_FILE"))
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {`;
  let out = gradle.replace(/^ {4}buildTypes \{/m, config);
  out = out.replace(/(getByName\("release"\) \{\n)/, '$1            signingConfig = signingConfigs.getByName("release")\n');
  if (out === gradle || !out.includes('signingConfig = signingConfigs.getByName("release")') || !out.includes('signingConfigs {')) {
    throw new Error('build.gradle.kts has an unknown form: signing could not be added');
  }
  return out;
}

if (process.env.ANDROID_KEYSTORE_FILE) {
  const file = path.join(app, 'build.gradle.kts');
  fs.writeFileSync(file, addSigning(fs.readFileSync(file, 'utf8')));
  console.log('release build: signed');
}
console.log('ok');
