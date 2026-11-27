// Dónde se guardan los datos compartidos del mapa: un archivo JSON dentro de este repositorio.
// Todos lo leen; para publicar cambios hace falta un token de GitHub con permiso de escritura
// en el repositorio (ver README → "Editar los datos compartidos").
export const GITHUB = {
  owner: 'vingignoli-commits',
  repo: 'mapa-santa-fe',
  branch: 'main',
  path: 'data/proyecto.json',
};
