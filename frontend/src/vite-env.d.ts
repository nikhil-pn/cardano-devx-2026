/// <reference types="vite/client" />
declare module "virtual:glide-deployment" {
  const deployment: unknown;
  export default deployment;
  export const deploymentFile: string;
  export const deploymentError: string | null;
}
