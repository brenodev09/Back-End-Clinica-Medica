import express from "express"
import bcrypt from "bcryptjs"
import db from "../database.js"
import {apenasAdmin} from "../middlewares/autorizacao.js"
import { autenticarToken } from "../middlewares/autenticacao.js"


const router = express.Router()

// médico + dados da conta (usuarios) + nome da especialidade; nunca devolve a senha
const SELECT_MEDICO = `
    select
        m.id,
        m.usuario_id,
        u.nome,
        u.email,
        u.telefone,
        u.cpf,
        u.foto_perfil as foto,
        u.ativo,
        m.crm,
        m.uf_crm,
        m.especialidade_id,
        e.nome as especialidade
    from medicos m
    inner join usuarios u on u.id = m.usuario_id
    left join especialidades e on e.id = m.especialidade_id
`


router.get("/", autenticarToken, apenasAdmin, async (req, res) =>{
    try{
        const sql = `${SELECT_MEDICO} order by m.id desc`

        const [medicos] = await db.query(sql)

        return res.json(medicos)
    } catch(error){
        console.error(error)
        return res.status(500).json({
            erro:"Erro ao listar os médicos cadastrados no sistema"
        })
    }
})


router.get("/:id", autenticarToken, apenasAdmin, async (req, res) => {
    try{
        const {id} = req.params
        const sql = `${SELECT_MEDICO} where m.id = ?`

        const [resultado] = await db.query(sql,[id])

        if (resultado.length === 0) {
            return res.status(404).json({
                erro:" Médico não cadastrado no sistema"
            })
        }

        return res.json(resultado[0])


    } catch(error){
        console.error(error)
        return res.status(500).json({
            erro:"Erro ao buscar esse médico"
        })
    }
})




router.post("/", autenticarToken, apenasAdmin, async (req, res) => {
    let conexao;

    try {
        const {
            nome,
            cpf,
            telefone,
            email,
            crm,
            uf_crm,
            especialidade_id,
            senha
        } = req.body;

        // 1. Validar os campos recebidos
        if (
            !nome?.trim() ||
            !cpf?.trim() ||
            !telefone?.trim() ||
            !email?.trim() ||
            !crm?.trim() ||
            !uf_crm?.trim() ||
            !especialidade_id ||
            !senha
        ) {
            return res.status(400).json({
                erro: "Preencha todos os campos do cadastro"
            });
        }

        if (senha.length < 8) {
            return res.status(400).json({
                erro: "A senha deve possuir pelo menos 8 caracteres"
            });
        }

        const emailFormatado = email.trim().toLowerCase();
        const ufFormatada = uf_crm.trim().toUpperCase();
        const crmFormatado = crm.trim();
        const cpfFormatado = cpf.trim();
        const telefoneFormatado = telefone.trim();
        const especialidadeId = Number(especialidade_id);

        if (!Number.isInteger(especialidadeId) || especialidadeId <= 0) {
            return res.status(400).json({
                erro: "Especialidade inválida"
            });
        }

        if (!/^[A-Z]{2}$/.test(ufFormatada)) {
            return res.status(400).json({
                erro: "Informe uma UF válida com duas letras"
            });
        }

        // 2. Criptografar a senha
        const senhaHash = await bcrypt.hash(senha, 10);

        // 3. Iniciar a conexão e a transação
        conexao = await db.getConnection();

        await conexao.beginTransaction();

        // 4. Verificar se a especialidade existe e está ativa
        const [especialidadesEncontradas] = await conexao.execute(
            `SELECT id
             FROM especialidades
             WHERE id = ? AND ativo = TRUE`,
            [especialidadeId]
        );

        if (especialidadesEncontradas.length === 0) {
            await conexao.rollback();

            return res.status(400).json({
                erro: "Especialidade não encontrada ou inativa"
            });
        }

        // 5. Criar a conta na tabela usuarios
        const [resultadoUsuario] = await conexao.execute(
            `INSERT INTO usuarios
                (nome, email, senha, telefone, cpf, tipo, ativo)
             VALUES (?, ?, ?, ?, ?, 'medico', TRUE)`,
            [
                nome.trim(),
                emailFormatado,
                senhaHash,
                telefoneFormatado,
                cpfFormatado
            ]
        );

        // ID do usuário recém-criado
        const usuarioId = resultadoUsuario.insertId;

        // 6. Criar o registro profissional na tabela medicos
        const [resultadoMedico] = await conexao.execute(
            `INSERT INTO medicos
                (usuario_id, crm, uf_crm, especialidade_id)
             VALUES (?, ?, ?, ?)`,
            [
                usuarioId,
                crmFormatado,
                ufFormatada,
                especialidadeId
            ]
        );

        // 7. Confirmar as duas operações
        await conexao.commit();

        return res.status(201).json({
            mensagem: "Médico cadastrado com sucesso!",
            medico: {
                id: resultadoMedico.insertId,
                usuario_id: usuarioId,
                nome: nome.trim(),
                email: emailFormatado,
                crm: crmFormatado,
                uf_crm: ufFormatada,
                especialidade_id: especialidadeId
            }
        });

    } catch (error) {
        // Desfazer as operações se alguma delas falhar
        if (conexao) {
            await conexao.rollback();
        }

        console.error("Erro ao cadastrar médico:", error);

        // Tratar duplicidades de campos UNIQUE
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Já existe um usuário com esse e-mail, CPF ou telefone, ou um médico com esse CRM e UF."
            });
        }

        return res.status(500).json({
            erro: "Erro ao cadastrar médico no sistema"
        });

    } finally {
        if (conexao) {
            conexao.release();
        }
    }
});



export default router