import express from "express"

const routes = express.Router()

routes.get("/", (req,res) =>{
   return res.json({
        mensagem:"A api esta funcionando corretamente"
    })
})


export default routes