import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import ts from 'typescript-eslint'
import { defineConfig } from 'eslint/config'

export default defineConfig({
  files: ['src/**/*.{ts,tsx}'],
  extends: [js.configs.recommended, ts.configs.recommended, hooks.configs.flat.recommended],
})
