/** Migrations are bundled as text, so that a service image needs no extra files. */
declare module "*.sql" {
  const text: string;
  export default text;
}
