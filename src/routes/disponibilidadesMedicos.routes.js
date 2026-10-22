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


router.post("/", autenticarToken, apenasAdmin, apenasMedico, async(req, res) =>{
    try{

        const {medico_id, dia_semana, hora_inicio, hora_fim, duracao_consulta_minutos, intervalo_minutos} = req.body

        if(!medico_id || !dia_semana || !hora_inicio || !hora_fim || !duracao_consulta_minutos || !intervalo_minutos) {
            return res.status(400).json({
                erro:"Preencha todos os campos para cadastrar disponibilidade"
            })
        }

        
    } catch(error){
        console.error(error)
        return res.status(500).json({
            erro:"Erro ao cadastrar essa disponibilidade"
        })
    } 
})

export default router