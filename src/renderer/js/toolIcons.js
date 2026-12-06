// Feature-panel header titles. The icon is drawn by CSS (.panel-title-icon[data-icon]
// in panels.css) so panel markup stays free of inline SVG.
export const panelTitle = (tool, text) =>
  `<div class="panel-header-title"><span class="panel-title-icon" data-icon="${tool}"></span>${text}</div>`;
