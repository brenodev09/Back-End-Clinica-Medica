import express from "express"
import db from "../database"
import { apenasAdmin, apenasMedico } from "../middlewares/autorizacao"
import { autenticarToken } from "../middlewares/autenticacao"

const router = express.Router()


router.get("/", autenticarToken, apenasAdmin, apenasMedico, async(req, res) =>{
    try{
        const sql = `select * from disponibilidades_medicos order by id desc`

        const [disponibilidades] = await db.query(sql)
        
        return res.json(disponibilidades)
    } catch(error){
        console.error(error)
        return res.status(500).json({
            erro:"Erro ao listar as disponibilidades"
        })
    }
})


export default router