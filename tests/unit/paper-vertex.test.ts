import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paperVertexShader } from '../../src/folia/shim/paper-vertex';

describe('Paper vertex program', () => {
  it('is the installed package’s, word for word', () => {
    const src = readFileSync('node_modules/@paper-design/shaders/dist/vertex-shader.js', 'utf8');
    const start = src.indexOf('const vertexShaderSource = `') + 'const vertexShaderSource = `'.length;
    expect(paperVertexShader).toBe(src.slice(start, src.indexOf('`;', start)));
  });
});
