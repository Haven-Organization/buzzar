import {
  Camera,
  FloatType,
  Layers,
  LinearFilter,
  OrthographicCamera,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  sRGBEncoding,
  Texture,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer";
import { OutlinePass } from "three/examples/jsm/postprocessing/OutlinePass";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass";
import { GammaCorrectionShader } from "three/examples/jsm/shaders/GammaCorrectionShader";

import { Layer } from "../common/Layers";
import { basePixelRatioFor, ShadowQualitySetting, RenderQuality } from "./renderer.common";

const QualityMSAA = {
  [RenderQuality.Low]: 1,
  [RenderQuality.Medium]: 4,
  [RenderQuality.High]: 8,
  [RenderQuality.Ultra]: 16,
};

const QualityAnisotropy = {
  [RenderQuality.Low]: 4,
  [RenderQuality.Medium]: 4,
  [RenderQuality.High]: 8,
  [RenderQuality.Ultra]: 16,
};

const QualityDirectionalShadowMapSize = {
  [RenderQuality.Low]: undefined,
  [RenderQuality.Medium]: new Vector2(512, 512),
  [RenderQuality.High]: new Vector2(1024, 1024),
  [RenderQuality.Ultra]: new Vector2(2048, 2048),
};

/** Buzzar: shadow map sizes (directional, point/spot) for your shadow setting. */
const ShadowQualitySizes: Record<string, [number, number]> = {
  [ShadowQualitySetting.Low]: [1024, 512],
  [ShadowQualitySetting.Medium]: [2048, 1024],
  [ShadowQualitySetting.High]: [4096, 2048],
};

const QualityShadowMapSize = {
  [RenderQuality.Low]: undefined,
  [RenderQuality.Medium]: new Vector2(512, 512),
  [RenderQuality.High]: new Vector2(512, 512),
  [RenderQuality.Ultra]: new Vector2(1024, 1024),
};

/**
 * The RenderPipeline class is intended to be just one of a few different options for render pipelines
 * for various platforms. This implementation is only focused on desktops with integrated or dedicated GPUs.
 * Further optimizations may be needed for mobile / VR where additional render passes have a higher perf impact.
 */
export class RenderPipeline {
  effectComposer: EffectComposer;
  renderPass: RenderPass;
  outlinePass: OutlinePass;
  bloomPass: UnrealBloomPass;
  gammaCorrectionPass: ShaderPass;
  outlineLayers: Layers;
  directionalShadowMapSize?: Vector2;
  shadowMapSize?: Vector2;

  constructor(
    private renderer: WebGLRenderer,
    private quality: RenderQuality,
    shadowQuality: ShadowQualitySetting = ShadowQualitySetting.Auto,
    devicePixelRatio = 1
  ) {
    const rendererSize = renderer.getSize(new Vector2());

    const target = new WebGLRenderTarget(rendererSize.width, rendererSize.height, {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      format: RGBAFormat,
      encoding: sRGBEncoding,
      samples: QualityMSAA[quality],
      type: FloatType,
    });

    rendererSize.width / rendererSize.height;

    const scene = new Scene();
    const camera = new Camera();

    this.effectComposer = new EffectComposer(renderer, target);
    this.renderPass = new RenderPass(scene, camera);
    this.outlinePass = new OutlinePass(rendererSize, scene, camera);
    this.bloomPass = new UnrealBloomPass(rendererSize, 0.4, 0.4, 0.9);
    this.bloomPass.renderTargetBright.texture.type = FloatType;

    for (const target of this.bloomPass.renderTargetsHorizontal) {
      target.texture.type = FloatType;
    }

    for (const target of this.bloomPass.renderTargetsVertical) {
      target.texture.type = FloatType;
    }

    this.gammaCorrectionPass = new ShaderPass(GammaCorrectionShader);

    this.effectComposer.addPass(this.renderPass);
    this.effectComposer.addPass(this.outlinePass);

    if (this.quality >= RenderQuality.High) {
      this.effectComposer.addPass(this.bloomPass);
    }

    this.effectComposer.addPass(this.gammaCorrectionPass);

    this.outlineLayers = new Layers();
    this.outlineLayers.set(Layer.EditorSelection);
    this.outlineLayers.enable(Layer.InteractableHighlight);
    // Light-blue hover outline (VRChat-style); also used for editor selection.
    this.outlinePass.visibleEdgeColor.set(0x7fd4ff);
    this.outlinePass.hiddenEdgeColor.set(0x1f5f80);
    this.outlinePass.edgeStrength = 4;
    this.outlinePass.edgeThickness = 1.5;

    this.basePixelRatio = basePixelRatioFor(this.quality, devicePixelRatio);
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.effectComposer.setPixelRatio(this.basePixelRatio);

    // Set the texture anisotropy which improves rendering at extreme angles.
    // Note this uses the GPU's maximum anisotropy with an upper limit of 8. We may want to bump this cap up to 16
    // but we should provide a quality setting for GPUs with a high max anisotropy but limited overall resources.
    Texture.DEFAULT_ANISOTROPY = Math.min(renderer.capabilities.getMaxAnisotropy(), QualityAnisotropy[quality]);

    this.renderer.shadowMap.enabled = quality >= RenderQuality.Medium;
    this.directionalShadowMapSize = QualityDirectionalShadowMapSize[quality];
    this.shadowMapSize = QualityShadowMapSize[quality];

    // Buzzar (Third Room #204): your shadow setting overrides the quality's (Off turns them off whatever worlds set).
    if (shadowQuality === ShadowQualitySetting.Off) {
      this.renderer.shadowMap.enabled = false;
      this.directionalShadowMapSize = undefined;
      this.shadowMapSize = undefined;
    } else if (shadowQuality && shadowQuality !== ShadowQualitySetting.Auto) {
      const [directional, other] = ShadowQualitySizes[shadowQuality];
      this.renderer.shadowMap.enabled = true;
      this.directionalShadowMapSize = new Vector2(directional, directional);
      this.shadowMapSize = new Vector2(other, other);
    }
  }

  private basePixelRatio = 1;
  /** Buzzar (Third Room #211): the dynamic resolution scale, 1 = the quality's own resolution. */
  resolutionScale = 1;

  /** Buzzar: the screen's density changed (browser zoom, another monitor). */
  setDevicePixelRatio(devicePixelRatio: number) {
    const base = basePixelRatioFor(this.quality, devicePixelRatio);
    if (base === this.basePixelRatio) return;
    this.basePixelRatio = base;
    this.renderer.setPixelRatio(base * this.resolutionScale);
    this.effectComposer.setPixelRatio(base * this.resolutionScale);
  }

  /** Screen pixels per CSS pixel at full scale (the quality's cap on the screen's density). */
  getBasePixelRatio() {
    return this.basePixelRatio;
  }

  setResolutionScale(scale: number) {
    if (scale === this.resolutionScale) return;
    this.resolutionScale = scale;
    this.renderer.setPixelRatio(this.basePixelRatio * scale);
    this.effectComposer.setPixelRatio(this.basePixelRatio * scale);
  }

  setSize(width: number, height: number) {
    this.renderer.setSize(width, height, false);
    this.effectComposer.setSize(width, height);
  }

  render(scene: Scene, camera: PerspectiveCamera | OrthographicCamera, dt: number) {
    if (this.renderer.xr.isPresenting) {
      this.renderer.render(scene, camera);
      return;
    }

    this.outlinePass.selectedObjects.length = 0;

    scene.traverse((child) => {
      if (child.layers.test(this.outlineLayers)) {
        this.outlinePass.selectedObjects.push(child);
      }
    });

    // Buzzar (Third Room #589): Low quality skips post-processing, which also skipped the outline, so nothing selected
    // in the editor (or pointed at) was highlighted. It now takes the outline path only while something is outlined.
    if (this.quality === RenderQuality.Low && this.outlinePass.selectedObjects.length === 0) {
      this.renderer.render(scene, camera);
    } else {
      this.renderPass.scene = scene;
      this.renderPass.camera = camera;
      this.outlinePass.renderScene = scene;
      this.outlinePass.renderCamera = camera;
      this.effectComposer.render(dt);
    }
  }
}
