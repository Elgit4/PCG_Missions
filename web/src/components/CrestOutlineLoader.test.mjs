import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CrestOutlineLoader } from './CrestOutlineLoader.tsx';
import { pcgCrestOutlinePath } from '../assets/pcg-crest-outline.ts';
const visualSystem = readFileSync(new URL('../../production.css', import.meta.url), 'utf8');
describe('CrestOutlineLoader', () => {
 it('renders only a compact startup spinner with no delayed branding artwork', () => {
  const markup = renderToStaticMarkup(createElement(CrestOutlineLoader));
  expect(markup).toContain('cmi-startup-spinner');
  expect(markup).toContain('role="status"');
  expect(markup).not.toContain('PCG MISSIONS');
  expect(markup).not.toContain('<svg');
  expect(markup).not.toContain('<img');
 });
 it('uses a compact ash-grey spinner on a light ash canvas', () => {
  expect(visualSystem).toContain('background: #f1f2f3 !important');
  expect(visualSystem).toContain('width: 22px');
  expect(visualSystem).toContain('height: 22px');
  expect(visualSystem).toContain('border-top-color: #8b9299');
  expect(visualSystem).toContain('border: 2px solid #d5d8dc');
 });
 it('animates quickly and respects reduced motion', () => {
  expect(visualSystem).toContain('animation: cmi-startup-spin .7s linear infinite');
  expect(visualSystem).toContain('@media (prefers-reduced-motion: reduce)');
  expect(visualSystem).toContain('.cmi-startup-spinner { animation: none; }');
 });
});
