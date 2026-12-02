import { defineConfig, type Plugin } from 'vite';

// The marketing site and the editor are two apps. In production the editor is
// served under /app/ next to the site. In development the editor runs on its
// own port, so the links point straight at it: the browser keeps one origin
// for the editor and the saved designs stay where they are.
const EDITOR_ORIGIN = process.env.OPENTEMPL_EDITOR_ORIGIN || 'http://localhost:5181';

function editorLinks(target: string): Plugin {
  return {
    name: 'opentempl-editor-links',
    transformIndexHtml(html) {
      // A relative "app/" link turns into /app/app/app/ when it is clicked
      // from inside the app, so it is always absolute.
      return html.replaceAll('href="/app/"', `href="${target}"`);
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [editorLinks(command === 'serve' ? EDITOR_ORIGIN : '/app/')],
  build: { outDir: '../../dist', emptyOutDir: true, target: 'es2022' },
}));
