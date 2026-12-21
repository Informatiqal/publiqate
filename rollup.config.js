import typescript from "@rollup/plugin-typescript";
import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import del from "rollup-plugin-delete";
import copy from "rollup-plugin-copy";
import replace from "@rollup/plugin-replace";

import pkg from "./package.json" with { type: "json" };

export default {
  input: "src/index.ts",
  output: [
    {
      format: "es",
      sourcemap: true,
      dir: "dist",
    },
  ],
  plugins: [
    json(),
    commonjs(),
    resolve({
      preferBuiltins: true,
    }),
    del({
      targets: "dist/*",
    }),
    typescript(),
    replace(
      {
        preventAssignment: true,
      },
      {
        __NAME: pkg.name,
        __VERSION: pkg.version,
        __DESCRIPTION: pkg.description,
      },
    ),
    copy({
      targets: [
        { src: "config-example.yaml", dest: "dist", rename: "config.yaml" },
        { src: "schemas", dest: "dist" },
        { src: "src/static", dest: "dist" },
      ],
    }),
  ],
};
