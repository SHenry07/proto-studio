import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    minify: false,
    cssMinify: false,
    modulePreload: false,
    outDir: 'pro.mira/ui',
    rollupOptions: { input: 'studio-viewer.html' },
  },
  plugins: [{
    name: 'inline-viewer',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['studio-viewer.html'];
      if (page.type !== 'asset' || typeof page.source !== 'string') throw new Error('Viewer HTML missing');
      let html = page.source;
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          const tag = new RegExp('<script[^>]+src="[^"]*/' + file.replace(/[.]/g, '\\.').replace(/[-]/g, '[-]') + '"[^>]*></script>');
          if (!tag.test(html)) throw new Error('Expected a single inline entry script');
          html = html.replace(tag, () => '<script>(()=>{\n"use strict";\n' + item.code.replace(/<\/script/gi, '<\\/script') + '\n})();</script>');
          delete bundle[file];
        } else if (file.endsWith('.css')) {
          const tag = new RegExp('<link[^>]+href="[^"]*/' + file.replace(/[.]/g, '\\.') + '"[^>]*>');
          if (typeof item.source !== 'string' || !tag.test(html)) throw new Error('Viewer stylesheet missing');
          const css = item.source;
          html = html.replace(tag, () => '<style>\n' + css + '\n</style>');
          delete bundle[file];
        }
      }
      page.source = html;
    },
  }],
});
