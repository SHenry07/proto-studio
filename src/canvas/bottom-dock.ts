import { element } from '../bridge/mira';
import type { Stage } from './stage';

export function bindDock(stage: Stage, check: () => void) {
  const viewport = element('vp-popover');
  const toggle = element('btn-dock-vp');
  toggle.onclick = () => {
    viewport.hidden = !viewport.hidden;
    toggle.setAttribute('aria-expanded', String(!viewport.hidden));
  };
  for (const button of viewport.querySelectorAll<HTMLButtonElement>('[data-vp]')) {
    button.onclick = () => {
      stage.setViewport(button.dataset.vp as 'phone' | 'desktop' | 'dual');
      viewport.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    };
  }
  element('btn-mode-annotate').onclick = () => stage.setMode('annotate');
  element('btn-mode-play').onclick = () => stage.setMode('play');
  element('btn-dock-check').onclick = check;
  element('btn-zoom-out').onclick = () => stage.pan.scale(1 / 1.16);
  element('btn-zoom-in').onclick = () => stage.pan.scale(1.16);
  element('btn-zoom-reset').onclick = element('btn-zoom-fit').onclick = () => stage.pan.fit();
}
