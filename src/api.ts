import { buildFallbackPlan } from './planner';
import type { PerceptionSummary, PlanResponse, SceneObject } from './types';

export async function requestPerception(sceneObjects: SceneObject[], rgbImageBase64: string): Promise<PerceptionSummary | null> {
  try {
    const response = await fetch('/api/perceive', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        scene_objects: sceneObjects,
        rgb_image_base64: rgbImageBase64,
        perception_backend: 'yolo'
      })
    });

    if (!response.ok) {
      throw new Error(`后端返回 ${response.status}`);
    }

    return (await response.json()) as PerceptionSummary;
  } catch (error) {
    console.warn('Perception request failed.', error);
    return null;
  }
}

export async function requestPlan(instruction: string, sceneObjects: SceneObject[], rgbImageBase64: string): Promise<PlanResponse> {
  try {
    const response = await fetch('/api/plan', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        instruction,
        scene_objects: sceneObjects,
        rgb_image_base64: rgbImageBase64,
        perception_backend: 'yolo'
      })
    });

    if (!response.ok) {
      throw new Error(`后端返回 ${response.status}`);
    }

    const data = (await response.json()) as Omit<PlanResponse, 'source'>;
    return {
      ...data,
      source: 'backend'
    };
  } catch (error) {
    console.warn('Backend unavailable, falling back to local planner.', error);
    return buildFallbackPlan(instruction, sceneObjects);
  }
}
