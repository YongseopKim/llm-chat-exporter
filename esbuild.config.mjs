import * as esbuild from 'esbuild';

const isWatch = process.argv.includes('--watch');
const buildId = `${Date.now()}`;

const commonOptions = {
  bundle: true,
  minify: !isWatch,
  sourcemap: isWatch,
  target: ['chrome90'],
  format: 'esm',
  define: {
    __LLM_CHAT_EXPORTER_BUILD_ID__: JSON.stringify(buildId),
  },
};

async function build() {
  // Background script (Service Worker)
  const backgroundContext = await esbuild.context({
    ...commonOptions,
    entryPoints: ['src/background.ts'],
    outfile: 'dist/background.js',
    format: 'esm',
  });

  // Content script
  const contentContext = await esbuild.context({
    ...commonOptions,
    entryPoints: ['src/content/index.ts'],
    outfile: 'dist/content.js',
    format: 'iife', // Content scripts need IIFE format
  });

  // Declared content script for Gemini's visual frames (manifest.json)
  const geminiVisualFrameContext = await esbuild.context({
    ...commonOptions,
    entryPoints: ['src/gemini-visual-frame.ts'],
    outfile: 'dist/gemini-visual-frame.js',
    format: 'iife',
  });

  const geminiPdfFrameContext = await esbuild.context({
    ...commonOptions,
    entryPoints: ['src/gemini-pdf-frame.ts'],
    outfile: 'dist/gemini-pdf-frame.js',
    format: 'iife',
  });

  const contexts = [backgroundContext, contentContext, geminiVisualFrameContext, geminiPdfFrameContext];

  if (isWatch) {
    console.log('Watching for changes...');
    await Promise.all(contexts.map(context => context.watch()));
  } else {
    await Promise.all(contexts.map(context => context.rebuild()));
    await Promise.all(contexts.map(context => context.dispose()));
    console.log('Build complete!');
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
