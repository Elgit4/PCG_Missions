import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrestOutlineLoader } from './CrestOutlineLoader.tsx';
import { pcgCrestOutlinePath } from '../assets/pcg-crest-outline.ts';
const visualSystem = readFileSync(new URL('../../production.css', import.meta.url), 'utf8');
describe('CrestOutlineLoader', () => {
 it('renders the original crest outline and product name', () => {
  const markup = renderToStaticMarkup(createElement(CrestOutlineLoader));
  expect(markup).toContain('viewBox="0 0 600 680"');
  expect(markup).toContain(pcgCrestOutlinePath.slice(0, 48));
  expect(markup).toContain('PCG MISSIONS');
  expect(markup).toContain('cmi-crest-outline-path');
  expect(markup).not.toContain('cmi-startup-spinner');
 });
 it('uses the enlarged crest with an ash-grey treatment', () => {
  expect(visualSystem).toContain('width: clamp(88px, 25vw, 120px)');
  expect(visualSystem).toContain('stroke: #8b9299');
  expect(visualSystem).toContain('background: #f1f2f3 !important');
  expect(visualSystem).toContain('font-size: 9px');
 });
 it('keeps the crest draw animation short and respects reduced motion', () => {
  expect(visualSystem).toContain('animation: cmi-crest-draw 1.15s ease-out forwards');
  expect(visualSystem).toContain('@media (prefers-reduced-motion: reduce)');
  expect(visualSystem).toContain('stroke-dashoffset: 0');
 });
 it('paints the crest in the initial HTML before the app bundle mounts', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  expect(html).toContain('pcg-startup-crest');
  expect(html).toContain('width:clamp(88px, 25vw, 120px)');
  expect(html).toContain('PCG MISSIONS');
  expect(html).toContain('id="root"><main class="pcg-startup-loader"');
  expect(html).not.toContain('pcg-startup-spinner');
 });
});
