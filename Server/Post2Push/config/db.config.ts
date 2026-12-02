import { requiredEnvironment } from './environment';

class DbConfig {
    public host: string;
    public database: string;
    public user: string;
    public password: string;
    public port: number;
    public connectionLimit: number;
    public waitForConnections: boolean;

    constructor() {
        this.host = 'localhost';
        this.database = requiredEnvironment('DATABASE_NAME');
        this.user = requiredEnvironment('DATABASE_USER');
        this.password = requiredEnvironment('DATABASE_PASSWORD');
        this.port = 3306;
        this.connectionLimit = 20;
        this.waitForConnections = true;
    }
}

export = DbConfig;