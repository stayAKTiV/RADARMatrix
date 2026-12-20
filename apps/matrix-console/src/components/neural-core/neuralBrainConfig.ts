import type { NeuralBrainProps } from './NeuralBrainCore';

/**
 * Brain renderer configuration for the RADARMatrix neural console.
 *
 * Starting values are migrated from the original RADARSite DuMb podcast
 * background (DimbCosmicBackground): deep black cosmic environment, silver
 * particles, slow automatic rotation and neural pulses. These are the
 * podcast background's starting configuration, not immutable Matrix values;
 * tune only after visual testing. Renderer defaults live in
 * NeuralBrainCore.getResolvedProps().
 */
export const neuralBrainConfig: NeuralBrainProps = {
  // Original renderer colours restored: deep black field, silver particles,
  // the brain's native rose mesh haze (#D8A8B0) and white neural pulses.
  backgroundColor: '#000000',
  particleColor: '#D9DEE8',
  meshColor: '#D8A8B0',
  pulseColor: '#FFFFFF',
  brainScale: 1.35,
  nodeBrightness: 0.9,
  lineBrightness: 0.46,
  lineWidth: 0.56,
  meshOpacity: 0.045,
  edgeGlow: 0.68,
  connectionDensity: 0.82,
  dissolveAmount: 0.48,
  densifyAmount: 0.28,
  autoRotation: true,
  autoRotationSpeed: 0.018,
  pulseEnabled: true,
  pulseInterval: 5.8,
  pulseBrightness: 0.72,
  backgroundParticleCount: 88,
};
