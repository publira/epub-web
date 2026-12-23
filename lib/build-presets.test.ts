import { describe, expect, it } from "vitest";

import {
  applyBuildPresetLimits,
  captureBuildPreset,
  decodeBuildPresets,
} from "./build-presets";
import { defaultBuildSettings } from "./build-settings";
import type { BuildSettings } from "./build-settings";

describe("build preset versions and limits", () => {
  it("migrates missing and unsupported fields independently", () => {
    const presets = decodeBuildPresets(
      JSON.stringify({
        presets: [
          {
            name: "Portable reader",
            settings: {
              direction: "ltr",
              layout: "pre-paginated",
              profile: "retired-profile",
              signedURL: "https://example.com/private",
              title: "Private title",
              viewport: {
                height: "0800",
                mode: "manual",
                normalizeRaster: true,
                width: "0600",
              },
            },
          },
          { name: "", settings: {} },
        ],
        version: 1,
      })
    );

    expect(presets).toStrictEqual([
      {
        adjusted: true,
        name: "Portable reader",
        settings: {
          ...defaultBuildSettings,
          direction: "ltr",
          viewport: {
            height: "800",
            mode: "manual",
            normalizeRaster: true,
            width: "600",
          },
        },
      },
    ]);
  });

  it("reads presets saved before the file format as EPUB without an adjustment", () => {
    const { outputFormat: _outputFormat, ...settings } = defaultBuildSettings;
    const saved = [
      { name: "Before", settings },
      { name: "Unknown", settings: { ...settings, outputFormat: "cb7" } },
      { name: "Comic", settings: { ...settings, outputFormat: "cbz" } },
    ];

    expect(
      decodeBuildPresets(JSON.stringify({ presets: saved, version: 1 }))
    ).toStrictEqual([
      { adjusted: false, name: "Before", settings: defaultBuildSettings },
      { adjusted: true, name: "Unknown", settings: defaultBuildSettings },
      {
        adjusted: false,
        name: "Comic",
        settings: { ...defaultBuildSettings, outputFormat: "cbz" },
      },
    ]);
  });

  it("keeps the page size of a CBZ whatever the EPUB layout is", () => {
    const values: BuildSettings = {
      ...defaultBuildSettings,
      layout: "reflowable",
      outputFormat: "cbz",
      viewport: {
        height: "800",
        mode: "manual",
        normalizeRaster: true,
        width: "600",
      },
    };

    expect(captureBuildPreset(values)).toStrictEqual(values);
  });

  it("rejects unknown versions and corrupted envelopes", () => {
    expect(decodeBuildPresets('{"presets":[],"version":2}')).toBeNull();
    expect(decodeBuildPresets("{")).toBeNull();
  });

  it("validates applicable settings and prunes inactive form inputs", () => {
    const values: BuildSettings = {
      ...defaultBuildSettings,
      imageQuality: {
        format: "jpeg",
        jpegQuality: "invalid",
        longEdge: "invalid",
        preset: "original",
      },
      viewport: {
        ...defaultBuildSettings.viewport,
        mode: "manual",
      },
    };

    expect(captureBuildPreset(values)).toBeNull();
    expect(
      captureBuildPreset({ ...values, layout: "reflowable" })
    ).toStrictEqual({
      ...defaultBuildSettings,
      layout: "reflowable",
    });
  });

  it("adapts a custom preset to tighter raster limits without changing the preset", () => {
    const preset = {
      adjusted: false,
      name: "Archive",
      settings: {
        ...defaultBuildSettings,
        imageQuality: {
          format: "jpeg",
          jpegQuality: "90",
          longEdge: "2400",
          preset: "custom",
        },
        viewport: {
          height: "1200",
          mode: "manual",
          normalizeRaster: true,
          width: "1200",
        },
      } satisfies BuildSettings,
    };

    expect(
      applyBuildPresetLimits(preset, {
        maxImageLongEdge: 1000,
        maxImagePixels: 600_000,
      })
    ).toStrictEqual({
      ...preset,
      adjusted: true,
      settings: {
        ...preset.settings,
        imageQuality: { ...preset.settings.imageQuality, longEdge: "1000" },
        viewport: { ...preset.settings.viewport, normalizeRaster: false },
      },
    });
    expect(preset.settings.imageQuality.longEdge).toBe("2400");
    expect(preset.settings.viewport.normalizeRaster).toBeTruthy();
  });
});
