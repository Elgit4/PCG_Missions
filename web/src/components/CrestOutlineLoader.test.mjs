import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrestOutlineLoader } from './CrestOutlineLoader.tsx';
import { pcgCrestOutlinePath } from '../assets/pcg-crest-outline.ts';
const visualSystem = readFileSync(new URL('../../production.css', import.meta.url), 'utf8');
describe('CrestOutlineLoader', () => {
 it('renders the unfilled animated crest and only the PCG Missions name', () => {
  const markup = renderToStaticMarkup(createElement(CrestOutlineLoader));
  expect(markup).toContain('viewBox="0 0 600 680"');
  expect(markup.split('<path').length - 1).toBe(1);
  expect(markup).toContain('fill="none"');
  expect(markup).toContain(pcgCrestOutlinePath.slice(0, 48));
  expect(markup).toContain('PCG MISSIONS');
  expect(markup).not.toContain('PEOPLE');
  expect(markup).not.toContain('cmi-loading-caption');
  expect(markup).not.toContain('cmi-loading-message');
  expect(markup).not.toContain('Preparing your ministry workspace');
  expect(markup).not.toContain('<img');
  expect(markup).not.toContain('spinner');
 });
 it('uses a white, theme-independent canvas and a black outline', () => {
  expect(visualSystem).toContain('--cmi-loader-accent: #000000');
  expect(visualSystem).toContain('--cmi-text: #000000');
  expect(visualSystem).toContain('background: #ffffff !important');
  expect(visualSystem).toContain('color: #000000 !important');
  expect(visualSystem).toContain('stroke: var(--cmi-loader-accent)');
  expect(visualSystem).toContain('stroke-width: 2.6');
  expect(visualSystem).toContain('color-scheme: light');
 });
 it('animates the crest outline and respects reduced motion', () => {
  expect(visualSystem).toContain('stroke-dashoffset: .995');
  expect(visualSystem).toContain('stroke-dashoffset: 0');
  expect(visualSystem).toContain('from { stroke-dashoffset: .995; }');
  expect(visualSystem).toContain('prefers-reduced-motion: reduce');
 });
});
