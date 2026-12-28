'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/** SwoopDive's own program for this system is built before, and from this source: without it the app would start and not see the screen. */
module.exports = function helperReady(root, platform = process.platform) {
  const own = {
    darwin: ['build/computer-helper/akron-computer-helper', 'native/computer-helper/AkronComputerHelper.swift', /let HELPER_VERSION = "([\d.]+)"/, 'build-computer-helper.sh'],
    linux: ['build/computer-helper-linux/akron-linux-helper', 'swoopdive/native/computer-helper-linux/helper/main.go', /const version = "([\d.]+)"/, 'build-computer-helper-linux.sh'],
  }[platform];
  if (!own) return ''; // Windows: the app has it made on the computer it runs on
  const [file, source, says, how] = own; const want = says.exec(fs.readFileSync(path.join(root, source), 'utf8'))[1];
  let is = 'not there'; try { is = execFileSync(path.join(root, file), ['--version'], { encoding: 'utf8', timeout: 20000 }).trim(); } catch (e) { if (e.code !== 'ENOENT') is = `not working (${e.message.split('\n')[0]})`; }
  if (is !== want) throw new Error(`${file} is ${is}, and its source is ${want}: run \`bash scripts/${how}\` first`);
  return is;
};
