import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'src/**/*', 'server/**/*', 'api/**/*', '.agents/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
