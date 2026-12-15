// Factories are invoked only inside the Worker, after the context type is known.
function getRendererRegistry() {
  return {
    haloflux: {
      id: 'haloflux',
      contextType: '2d',
      factory: () => createHaloFluxRenderer(),
    },
    'haloflux-webgl2': {
      id: 'haloflux-webgl2',
      contextType: 'webgl2',
      contextOptions: {
        alpha: false, antialias: false, depth: false, stencil: false,
        preserveDrawingBuffer: false, powerPreference: 'default',
      },
      factory: lifecycle => createReleaseWebGL2Renderer(lifecycle),
    },
  };
}
