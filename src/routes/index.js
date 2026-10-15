import express from "express"

import usuariosRoutes from "../routes/usuarios.routes.js"
import especialidadesRoutes from "../routes/especialidades.routes.js"


const routes = express.Router()

routes.get("/", (req,res) =>{
   return res.json({
        mensagem:"A api esta funcionando corretamente"
    })
})

routes.use("/usuarios", usuariosRoutes)
routes.use("/especialidades", especialidadesRoutes)


export default routes