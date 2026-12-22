declare module "virtual:ciel-locale/*" {
  const catalog: Record<string, string | Partial<Record<Intl.LDMLPluralRule, string>>>;
  export default catalog;
}
