import express from "express"
import bcrypt from "bcryptjs"
import db from "../database"
import jwt from "jsonwebtoken"
import { autenticarToken } from "../middlewares/autenticacao"
import upload from "../../config/multer"

const router = express.Router()

router.get("/", autenticarToken, async (req, res) => {
    try {
        const sql = 'select * from usuarios order by id desc'

        const [usuarios] = await db.query(sql)

        return res.json(usuarios)

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao listar os usuários."
        })
    }
})

router.get("/:id", autenticarToken, async (req, res) => {

    try {
        const { id } = req.params
        const sql = 'select * from usuarios where id = ?'

        const [resultado] = await db.query(sql, [id])

        if (resultado.affectedRows === 0) {
            return res.status(400).json({
                mensagem: "Usuário não encontrado"
            })
        }

        return res.json(resultado, [0])
    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao buscar este usuário"
        })
    }
})


// cadastro do usuario no sistema
router.post("/", async(req, res) =>{
    try{
        const corpo = req.body || {}
        const nome = corpo.nome ?? corpo.name
        const email = String(corpo.email ?? "").trim().toLocaleLowerCase()
        const senha = corpo.senha ?? corpo.password

        if(!nome || !email || !senha) {
            return res.status(400).json({
                erro:"Preencha todos os campos para finalizar o cadastro"
            })
        }


        const [usuarioExiste] = await db.query('select id from usuarios where email = ?', [email])
        if(usuarioExiste.lenght > 0 ){
            return res.status(400).json({
                mensagem:"Este email ja esta cadastrado!"
            })
        }

        const senhaCriptografada = await bcrypt.hash(senha, 10)
        const sql = 'insert into usuarios(nome, email, senha) values (?,?,?)'

        const [resultado] = await db.query(sql,[nome,email,senhaCriptografada])
        const [usuarioCriado] = await db.query(
        'select id, nome, email, tipo, ativo, criado_em, atualizado_em from usuarios where id = ?', [resultado.insertId])

        return res.status(201).json(usuarioCriado[0])

    } catch(error){
        console.error(error)
        return res.status(500).json({
            erro:"Erro ao cadastrar o usuário"
        })
    }
})