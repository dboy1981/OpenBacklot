import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProject, openProject } from '../packages/project/index.js';
import { buildPrompt, safeAreaGuidance } from '../packages/production/frame-prompt.js';
import {
  classifyShotRisk,
  recommendModelRoute,
  buildShotCostOptions
} from '../packages/production/model-routing-matrix.js';
import { recommendFailureStrategy } from '../apps/service/take-failures.js';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

