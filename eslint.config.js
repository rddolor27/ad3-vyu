import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettierConfig from 'eslint-config-prettier'
import reactHooks from 'eslint-plugin-react-hooks'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import unusedImports from 'eslint-plugin-unused-imports'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const VAGUE_NAME =
	'/^(run|start|stop|handle|process|execute|exec|doIt|doWork|go|update|init|work|manage|tick|step|data|tmp|temp|res|val|obj|cb|helper|util|utils|foo|bar|baz|stuff|thing)$/'
const VAGUE_NAME_MESSAGE =
	'Bare verb or vague noun as a name: say what it acts on or holds (runDeviceShell, dragStart, testRun, frameBytes).'
const VAGUE_NAME_SELECTORS = [
	`VariableDeclarator > Identifier.id[name=${VAGUE_NAME}]`,
	`VariableDeclarator > ObjectPattern > Property > Identifier.value[name=${VAGUE_NAME}]`,
	`VariableDeclarator > ArrayPattern > Identifier[name=${VAGUE_NAME}]`,
	`FunctionDeclaration > Identifier.id[name=${VAGUE_NAME}]`,
	`:function > Identifier.params[name=${VAGUE_NAME}]`,
	`:function > ObjectPattern > Property > Identifier.value[name=${VAGUE_NAME}]`,
].map((selector) => ({ selector, message: VAGUE_NAME_MESSAGE }))

export default defineConfig([
	globalIgnores(['dist/**', 'src-tauri/**', 'docs/**', '.claude/**']),

	js.configs.recommended,
	tseslint.configs.recommended,
	prettierConfig,

	{
		files: ['**/*.{js,mjs,cjs,ts,tsx}'],
		plugins: {
			'unused-imports': unusedImports,
			'simple-import-sort': simpleImportSort,
		},
		rules: {
			'@typescript-eslint/no-unused-vars': 'off',
			'unused-imports/no-unused-imports': 'error',
			'unused-imports/no-unused-vars': 'error',
			'simple-import-sort/imports': 'error',
			'simple-import-sort/exports': 'error',
			'no-trailing-spaces': 'error',
			'eol-last': ['error', 'always'],
			'no-else-return': 'error',
			'no-lonely-if': 'error',
			'no-unneeded-ternary': 'error',
			'no-useless-catch': 'error',
			'no-useless-rename': 'error',
			'no-useless-return': 'error',
			'prefer-const': 'error',
		},
	},

	{
		files: ['*.config.{js,ts}', 'scripts/**/*.mjs'],
		languageOptions: { globals: globals.node },
	},

	{
		files: ['src/**/*.{ts,tsx}'],
		extends: [reactHooks.configs.flat['recommended-latest']],
		languageOptions: {
			globals: globals.browser,
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
		rules: {
			'@typescript-eslint/no-unnecessary-type-assertion': 'error',
			'@typescript-eslint/no-unnecessary-boolean-literal-compare':
				'error',
			'@typescript-eslint/explicit-function-return-type': 'error',
			'@typescript-eslint/no-explicit-any': 'error',
			'@typescript-eslint/no-non-null-assertion': 'error',
			'@typescript-eslint/consistent-type-assertions': [
				'error',
				{ assertionStyle: 'never' },
			],
			'func-style': ['error', 'expression'],
			'no-console': 'error',
			'no-restricted-syntax': [
				'error',
				{
					selector: 'ExportDefaultDeclaration',
					message: 'Use named exports.',
				},
				...VAGUE_NAME_SELECTORS,
			],
		},
	},
])
