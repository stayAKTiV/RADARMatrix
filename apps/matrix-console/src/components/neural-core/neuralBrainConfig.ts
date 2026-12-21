import type { NeuralBrainProps } from './NeuralBrainCore';

/**
 * Brain renderer configuration for the RADARMatrix neural console.
 *
 * The 3D renderer is a faithful port of the original RADARSite
 * NeuralBrainCore.js canvas view: the same wireframe topology, node size
 * tiers, depth/rim alpha model, dissolve sweep, graph-propagated impulses,
 * translucent mesh haze and drifting background particles. The palette is the
 * original canvas palette — black field, pale silver fibres/nodes, blush-pink
 * mesh haze and white-hot electrical flashes — and every motion/geometry
 * default stays verbatim from the original source (brainScale 1.15, nodeSize
 * 0.55, nodeBrightness 1.08, lineBrightness 0.55, lineWidth 0.6,
 * pulseInterval 4.4, pulseSpeed 1, pulseBrightness 1, meshOpacity 0.045,
 * edgeGlow 0.8, dissolve 0.6, densify 0.5, autoRotationSpeed 0.03,
 * backgroundParticleCount 44, connectionDensity 1).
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
