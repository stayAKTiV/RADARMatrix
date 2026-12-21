import type { NeuralBrainProps } from './NeuralBrainCore';

/**
 * Brain renderer configuration for the RADARMatrix neural console.
 *
 * These are the original RADARSite NeuralBrainCore.js source defaults, kept
 * verbatim so the Matrix brain preserves the RADARCharts visual identity:
 * deep black field, silver particles, the rose mesh haze (#D8A8B0), white
 * neural pulses, 4.4s pulse interval and 44 background particles.
 * Renderer defaults live in NeuralBrainCore.getResolvedProps().
 */
export const neuralBrainConfig: NeuralBrainProps = {
  backgroundColor: '#000000',
  particleColor: '#D9DEE8',
  meshColor: '#D8A8B0',
  pulseColor: '#FFFFFF',
  brainScale: 1.15,
  nodeSize: 0.55,
  nodeBrightness: 1.08,
  lineBrightness: 0.55,
  lineWidth: 0.6,
  meshOpacity: 0.045,
  edgeGlow: 0.8,
  connectionDensity: 1,
  dissolveAmount: 0.6,
  densifyAmount: 0.5,
  autoRotation: true,
  autoRotationSpeed: 0.03,
  pulseEnabled: true,
  pulseInterval: 4.4,
  pulseSpeed: 1,
  pulseBrightness: 1,
  backgroundParticleCount: 44,
};
