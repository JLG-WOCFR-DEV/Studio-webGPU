// Three.js r185 - Node System

// global
diagnostic( off, derivative_uniformity );


// structs

struct OutputStruct {
	@location( 0 ) color: vec4<f32>
};
var<private> output : OutputStruct;

// uniforms
@binding( 1 ) @group( 1 ) var nodeUniform31_sampler : sampler;
@binding( 2 ) @group( 1 ) var nodeUniform31 : texture_2d<f32>;
@binding( 3 ) @group( 1 ) var nodeUniform38_sampler : sampler;
@binding( 4 ) @group( 1 ) var nodeUniform38 : texture_2d<f32>;
@binding( 5 ) @group( 1 ) var nodeUniform49_sampler : sampler;
@binding( 6 ) @group( 1 ) var nodeUniform49 : texture_2d<f32>;

struct objectStruct {
	nodeUniform0 : vec3<f32>,
	nodeUniform1 : f32,
	nodeUniform2 : f32,
	nodeUniform3 : f32,
	nodeUniform5 : mat3x3<f32>,
	nodeUniform6 : f32,
	nodeUniform7 : vec3<f32>,
	nodeUniform8 : f32,
	nodeUniform9 : f32,
	nodeUniform10 : f32,
	nodeUniform11 : f32,
	nodeUniform12 : vec3<f32>,
	nodeUniform13 : vec3<f32>,
	nodeUniform14 : f32,
	nodeUniform16 : mat4x4<f32>,
	nodeUniform18 : f32,
	nodeUniform19 : f32,
	nodeUniform21 : f32,
	nodeUniform22 : mat4x4<f32>,
	nodeUniform23 : f32,
	nodeUniform24 : vec2<f32>,
	nodeUniform26 : f32,
	nodeUniform27 : f32,
	nodeUniform28 : vec2<f32>,
	nodeUniform29 : vec2<f32>,
	nodeUniform30 : f32,
	nodeUniform32 : f32,
	nodeUniform33 : f32,
	nodeUniform34 : f32,
	nodeUniform35 : vec3<f32>,
	nodeUniform36 : f32,
	nodeUniform37 : f32,
	nodeUniform39 : f32,
	nodeUniform44 : f32,
	nodeUniform45 : mat4x4<f32>,
	nodeUniform47 : f32,
	nodeUniform48 : f32,
	nodeUniform50 : f32
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

struct renderStruct {
	nodeUniform20 : f32,
	cameraProjectionMatrix : mat4x4<f32>,
	cameraViewMatrix : mat4x4<f32>,
	nodeUniform42 : vec3<f32>,
	nodeUniform43 : vec3<f32>,
	nodeUniform40 : vec3<f32>,
	nodeUniform41 : vec3<f32>,
	cameraWorldMatrix : mat4x4<f32>,
	cameraPosition : vec3<f32>
};
@binding( 0 ) @group( 0 )
var<uniform> render : renderStruct;

// vars
var<private> DiffuseColor : vec4<f32>;
var<private> Metalness : f32;
var<private> Roughness : f32;
var<private> normalViewGeometry : vec3<f32>;
var<private> nodeVar0 : vec3<f32>;
var<private> IOR : f32;
var<private> SpecularColor : vec3<f32>;
var<private> nodeVar1 : f32;
var<private> SpecularColorBlended : vec3<f32>;
var<private> SpecularF90 : f32;
var<private> DiffuseContribution : vec3<f32>;
var<private> Transmission : f32;
var<private> Thickness : f32;
var<private> AttenuationDistance : f32;
var<private> AttenuationColor : vec3<f32>;
var<private> EmissiveColor : vec3<f32>;
var<private> Output : vec4<f32>;
var<private> glassV : vec3<f32>;
var<private> NORMAL_normalView : vec3<f32>;
var<private> normalView : vec3<f32>;
var<private> normalWorld : vec3<f32>;
var<private> glassN : vec3<f32>;
var<private> glassModelScale : vec3<f32>;
var<private> nodeVar2 : vec3<f32>;
var<private> nodeVar3 : vec3<f32>;
var<private> glassOffG : vec3<f32>;
var<private> nodeVar4 : vec4<f32>;
var<private> nodeVar5 : vec2<f32>;
var<private> nodeVar6 : vec2<f32>;
var<private> glassUvG : vec2<f32>;
var<private> nodeVar7 : f32;
var<private> nodeVar8 : vec3<f32>;
var<private> nodeVar9 : vec3<f32>;
var<private> nodeVar10 : vec4<f32>;
var<private> nodeVar11 : vec2<f32>;
var<private> nodeVar12 : vec2<f32>;
var<private> glassUvR : vec2<f32>;
var<private> nodeVar13 : vec3<f32>;
var<private> nodeVar14 : vec3<f32>;
var<private> nodeVar15 : vec4<f32>;
var<private> nodeVar16 : vec2<f32>;
var<private> nodeVar17 : vec2<f32>;
var<private> glassUvB : vec2<f32>;
var<private> nodeVar18 : f32;
var<private> glassLod : f32;
var<private> glassAcc : vec3<f32>;
var<private> glassAccA : f32;
var<private> nodeVar19 : f32;
var<private> nodeVar20 : vec2<f32>;
var<private> nodeVar21 : vec4<f32>;
var<private> nodeVar22 : vec4<f32>;
var<private> nodeVar23 : vec4<f32>;
var<private> nodeVar24 : f32;
var<private> nodeVar25 : vec4<f32>;
var<private> nodeVar26 : vec3<f32>;
var<private> nodeVar27 : f32;
var<private> glassT : vec3<f32>;
var<private> nodeVar28 : vec4<f32>;
var<private> nodeVar29 : vec3<f32>;
var<private> glassBackdrop : vec4<f32>;
var<private> nodeVar30 : f32;
var<private> nodeVar31 : f32;
var<private> nodeVar32 : vec3<f32>;
var<private> nodeVar33 : vec4<f32>;
var<private> nodeVar34 : vec4<f32>;
var<private> nodeVar35 : vec3<f32>;
var<private> nodeVar36 : vec3<f32>;
var<private> nodeVar37 : f32;
var<private> nodeVar38 : vec3<f32>;
var<private> nodeVar39 : vec3<f32>;
var<private> directDiffuse : vec3<f32>;
var<private> nodeVar40 : vec3<f32>;
var<private> nodeVar41 : vec3<f32>;
var<private> nodeVar42 : vec3<f32>;
var<private> directSpecular : vec3<f32>;
var<private> positionViewDirection : vec3<f32>;
var<private> nodeVar43 : vec3<f32>;
var<private> nodeVar44 : f32;
var<private> nodeVar45 : f32;
var<private> nodeVar46 : f32;
var<private> nodeVar47 : vec4<f32>;
var<private> nodeVar48 : vec4<f32>;
var<private> nodeVar49 : vec3<f32>;
var<private> nodeVar50 : f32;
var<private> nodeVar51 : f32;
var<private> nodeVar52 : vec3<f32>;
var<private> nodeVar53 : vec3<f32>;
var<private> nodeVar54 : vec3<f32>;
var<private> irradiance : vec3<f32>;
var<private> nodeVar55 : vec3<f32>;
var<private> radiance : vec3<f32>;
var<private> nodeVar56 : f32;
var<private> nodeVar57 : f32;
var<private> nodeVar58 : f32;
var<private> nodeVar59 : vec3<f32>;
var<private> nodeVar60 : f32;
var<private> nodeVar61 : f32;
var<private> nodeVar62 : f32;
var<private> nodeVar63 : vec2<f32>;
var<private> nodeVar64 : vec4<f32>;
var<private> nodeVar65 : vec3<f32>;
var<private> nodeVar66 : f32;
var<private> nodeVar67 : f32;
var<private> nodeVar68 : f32;
var<private> nodeVar69 : f32;
var<private> nodeVar70 : f32;
var<private> nodeVar71 : vec2<f32>;
var<private> nodeVar72 : vec4<f32>;
var<private> nodeVar73 : vec3<f32>;
var<private> nodeVar74 : vec3<f32>;
var<private> iblIrradiance : vec3<f32>;
var<private> nodeVar75 : f32;
var<private> nodeVar76 : f32;
var<private> nodeVar77 : f32;
var<private> nodeVar78 : f32;
var<private> nodeVar79 : f32;
var<private> nodeVar80 : f32;
var<private> nodeVar81 : vec2<f32>;
var<private> nodeVar82 : vec4<f32>;
var<private> nodeVar83 : vec3<f32>;
var<private> nodeVar84 : f32;
var<private> nodeVar85 : f32;
var<private> nodeVar86 : f32;
var<private> nodeVar87 : f32;
var<private> nodeVar88 : f32;
var<private> nodeVar89 : vec2<f32>;
var<private> nodeVar90 : vec4<f32>;
var<private> nodeVar91 : vec3<f32>;
var<private> nodeVar92 : vec3<f32>;
var<private> nodeVar93 : vec3<f32>;
var<private> nodeVar94 : vec3<f32>;
var<private> nodeVar95 : vec3<f32>;
var<private> indirectDiffuse : vec3<f32>;
var<private> nodeVar96 : vec3<f32>;
var<private> singleScatteringDielectric : vec3<f32>;
var<private> multiScatteringDielectric : vec3<f32>;
var<private> singleScatteringMetallic : vec3<f32>;
var<private> multiScatteringMetallic : vec3<f32>;
var<private> nodeVar97 : f32;
var<private> nodeVar98 : vec4<f32>;
var<private> nodeVar99 : vec3<f32>;
var<private> nodeVar100 : f32;
var<private> nodeVar101 : vec3<f32>;
var<private> nodeVar102 : vec3<f32>;
var<private> nodeVar103 : vec3<f32>;
var<private> nodeVar104 : vec3<f32>;
var<private> nodeVar105 : vec3<f32>;
var<private> nodeVar106 : vec3<f32>;
var<private> nodeVar107 : vec3<f32>;
var<private> nodeVar108 : f32;
var<private> nodeVar109 : f32;
var<private> nodeVar110 : f32;
var<private> nodeVar111 : vec3<f32>;
var<private> nodeVar112 : vec3<f32>;
var<private> nodeVar113 : vec3<f32>;
var<private> nodeVar114 : vec3<f32>;
var<private> nodeVar115 : vec3<f32>;
var<private> nodeVar116 : vec3<f32>;
var<private> nodeVar117 : f32;
var<private> nodeVar118 : vec4<f32>;
var<private> nodeVar119 : vec3<f32>;
var<private> nodeVar120 : f32;
var<private> nodeVar121 : vec3<f32>;
var<private> nodeVar122 : vec3<f32>;
var<private> nodeVar123 : vec3<f32>;
var<private> nodeVar124 : vec3<f32>;
var<private> nodeVar125 : vec3<f32>;
var<private> nodeVar126 : vec3<f32>;
var<private> nodeVar127 : vec3<f32>;
var<private> nodeVar128 : f32;
var<private> nodeVar129 : f32;
var<private> nodeVar130 : f32;
var<private> nodeVar131 : vec3<f32>;
var<private> nodeVar132 : vec3<f32>;
var<private> nodeVar133 : vec3<f32>;
var<private> nodeVar134 : vec3<f32>;
var<private> nodeVar135 : vec3<f32>;
var<private> nodeVar136 : vec3<f32>;
var<private> nodeVar137 : vec3<f32>;
var<private> nodeVar138 : vec3<f32>;
var<private> nodeVar139 : vec3<f32>;
var<private> nodeVar140 : vec3<f32>;
var<private> nodeVar141 : vec3<f32>;
var<private> nodeVar142 : vec3<f32>;
var<private> nodeVar143 : vec3<f32>;
var<private> nodeVar144 : vec3<f32>;
var<private> nodeVar145 : vec3<f32>;
var<private> nodeVar146 : vec3<f32>;
var<private> nodeVar147 : vec3<f32>;
var<private> nodeVar148 : vec3<f32>;
var<private> nodeVar149 : vec3<f32>;
var<private> indirectSpecular : vec3<f32>;
var<private> nodeVar150 : vec3<f32>;
var<private> nodeVar151 : vec3<f32>;
var<private> ambientOcclusion : f32;
var<private> nodeVar152 : vec3<f32>;
var<private> nodeVar153 : f32;
var<private> nodeVar154 : f32;
var<private> nodeVar155 : f32;
var<private> nodeVar156 : f32;
var<private> nodeVar157 : f32;
var<private> nodeVar158 : f32;
var<private> nodeVar159 : f32;
var<private> nodeVar160 : f32;
var<private> nodeVar161 : f32;
var<private> nodeVar162 : f32;
var<private> nodeVar163 : f32;
var<private> nodeVar164 : vec3<f32>;
var<private> totalDiffuse : vec3<f32>;
var<private> nodeVar165 : vec3<f32>;
var<private> nodeVar166 : vec4<f32>;
var<private> totalSpecular : vec3<f32>;
var<private> nodeVar167 : vec3<f32>;
var<private> outgoingLight : vec3<f32>;
var<private> nodeVar168 : vec3<f32>;
var<private> nodeVar169 : vec4<f32>;

// codes
fn mx_floor ( x : f32 ) -> i32 {

	var nodeVar0 : f32;

	nodeVar0 = x;

	return i32( floor( nodeVar0 ) );

}

fn mx_fade ( t : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = t;

	return ( ( ( nodeVar0 * nodeVar0 ) * nodeVar0 ) * ( ( nodeVar0 * ( ( nodeVar0 * 6.0 ) - 15.0 ) ) + 10.0 ) );

}

fn mx_rotl32 ( x : u32, k : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : u32;

	nodeVar0 = k;
	nodeVar1 = x;

	return ( ( nodeVar1 << u32( nodeVar0 ) ) | ( nodeVar1 >> u32( ( 32 - nodeVar0 ) ) ) );

}

fn mx_bjfinal ( a : u32, b : u32, c : u32 ) -> u32 {

	var nodeVar0 : u32;
	var nodeVar1 : u32;
	var nodeVar2 : u32;

	nodeVar0 = c;
	nodeVar1 = b;
	nodeVar2 = a;
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 14 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - mx_rotl32( nodeVar0, 11 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - mx_rotl32( nodeVar2, 25 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 16 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - mx_rotl32( nodeVar0, 4 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - mx_rotl32( nodeVar2, 14 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 24 ) );

	return nodeVar0;

}

fn mx_hash_int_2 ( x : i32, y : i32, z : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : u32;
	var nodeVar6 : u32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = 3u;
	nodeVar4 = 0u;
	nodeVar5 = 0u;
	nodeVar6 = 0u;
	nodeVar6 = ( ( 3735928559u + ( nodeVar3 << 2u ) ) + 13u );
	nodeVar5 = nodeVar6;
	nodeVar4 = nodeVar5;
	nodeVar4 = ( nodeVar4 + u32( nodeVar2 ) );
	nodeVar5 = ( nodeVar5 + u32( nodeVar1 ) );
	nodeVar6 = ( nodeVar6 + u32( nodeVar0 ) );

	return mx_bjfinal( nodeVar4, nodeVar5, nodeVar6 );

}

fn mx_hash_vec3_1 ( x : i32, y : i32, z : i32 ) -> vec3<u32> {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = mx_hash_int_2( nodeVar2, nodeVar1, nodeVar0 );
	nodeVar4 = vec3<u32>( 0u, 0u, 0u );
	nodeVar4.x = ( nodeVar3 & 255u );
	nodeVar4.y = ( ( nodeVar3 >> 8u ) & 255u );
	nodeVar4.z = ( ( nodeVar3 >> 16u ) & 255u );

	return nodeVar4;

}

fn mx_select ( b : bool, t : f32, f : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : bool;
	var nodeVar3 : f32;

	nodeVar0 = f;
	nodeVar1 = t;
	nodeVar2 = b;

	return select( nodeVar0, nodeVar1, nodeVar2 );

}

fn mx_negate_if ( val : f32, b : bool ) -> f32 {

	var nodeVar0 : bool;
	var nodeVar1 : f32;
	var nodeVar2 : f32;

	nodeVar0 = b;
	nodeVar1 = val;

	return select( nodeVar1, ( - nodeVar1 ), nodeVar0 );

}

fn mx_gradient_float_1 ( hash : u32, x : f32, y : f32, z : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;
	nodeVar4 = ( nodeVar3 & 15u );
	nodeVar5 = mx_select( ( nodeVar4 < 8u ), nodeVar2, nodeVar1 );
	nodeVar6 = mx_select( ( nodeVar4 < 4u ), nodeVar1, mx_select( ( ( nodeVar4 == 12u ) || ( nodeVar4 == 14u ) ), nodeVar2, nodeVar0 ) );

	return ( mx_negate_if( nodeVar5, bool( ( nodeVar4 & 1u ) ) ) + mx_negate_if( nodeVar6, bool( ( nodeVar4 & 2u ) ) ) );

}

fn mx_gradient_vec3_1 ( hash : vec3<u32>, x : f32, y : f32, z : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;

	return vec3<f32>( mx_gradient_float_1( nodeVar3.x, nodeVar2, nodeVar1, nodeVar0 ), mx_gradient_float_1( nodeVar3.y, nodeVar2, nodeVar1, nodeVar0 ), mx_gradient_float_1( nodeVar3.z, nodeVar2, nodeVar1, nodeVar0 ) );

}

fn mx_trilerp_1 ( v0 : vec3<f32>, v1 : vec3<f32>, v2 : vec3<f32>, v3 : vec3<f32>, v4 : vec3<f32>, v5 : vec3<f32>, v6 : vec3<f32>, v7 : vec3<f32>, s : f32, t : f32, r : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<f32>;
	var nodeVar4 : vec3<f32>;
	var nodeVar5 : vec3<f32>;
	var nodeVar6 : vec3<f32>;
	var nodeVar7 : vec3<f32>;
	var nodeVar8 : vec3<f32>;
	var nodeVar9 : vec3<f32>;
	var nodeVar10 : vec3<f32>;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : f32;

	nodeVar0 = r;
	nodeVar1 = t;
	nodeVar2 = s;
	nodeVar3 = v7;
	nodeVar4 = v6;
	nodeVar5 = v5;
	nodeVar6 = v4;
	nodeVar7 = v3;
	nodeVar8 = v2;
	nodeVar9 = v1;
	nodeVar10 = v0;
	nodeVar11 = ( 1.0 - nodeVar2 );
	nodeVar12 = ( 1.0 - nodeVar1 );
	nodeVar13 = ( 1.0 - nodeVar0 );

	return ( ( vec3<f32>( nodeVar13 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar10 * vec3<f32>( nodeVar11 ) ) + ( nodeVar9 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar8 * vec3<f32>( nodeVar11 ) ) + ( nodeVar7 * vec3<f32>( nodeVar2 ) ) ) ) ) ) + ( vec3<f32>( nodeVar0 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar6 * vec3<f32>( nodeVar11 ) ) + ( nodeVar5 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar4 * vec3<f32>( nodeVar11 ) ) + ( nodeVar3 * vec3<f32>( nodeVar2 ) ) ) ) ) ) );

}

fn mx_gradient_scale3d_1 ( v : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;

	nodeVar0 = v;

	return ( vec3<f32>( 0.982 ) * nodeVar0 );

}

fn mx_perlin_noise_vec3_1 ( p : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : i32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;
	var nodeVar7 : f32;
	var nodeVar8 : f32;
	var nodeVar9 : f32;
	var nodeVar10 : f32;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : vec3<f32>;

	nodeVar0 = p;
	nodeVar1 = 0;
	nodeVar2 = 0;
	nodeVar3 = 0;
	nodeVar4 = nodeVar0.x;
	nodeVar1 = mx_floor( nodeVar4 );
	nodeVar5 = ( nodeVar4 - f32( nodeVar1 ) );
	nodeVar6 = nodeVar0.y;
	nodeVar2 = mx_floor( nodeVar6 );
	nodeVar7 = ( nodeVar6 - f32( nodeVar2 ) );
	nodeVar8 = nodeVar0.z;
	nodeVar3 = mx_floor( nodeVar8 );
	nodeVar9 = ( nodeVar8 - f32( nodeVar3 ) );
	nodeVar10 = mx_fade( nodeVar5 );
	nodeVar11 = mx_fade( nodeVar7 );
	nodeVar12 = mx_fade( nodeVar9 );
	nodeVar13 = mx_trilerp_1( mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, nodeVar2, nodeVar3 ), nodeVar5, nodeVar7, nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), nodeVar2, nodeVar3 ), ( nodeVar5 - 1.0 ), nodeVar7, nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, ( nodeVar2 + 1 ), nodeVar3 ), nodeVar5, ( nodeVar7 - 1.0 ), nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), nodeVar3 ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, nodeVar2, ( nodeVar3 + 1 ) ), nodeVar5, nodeVar7, ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), nodeVar2, ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), nodeVar7, ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), nodeVar5, ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), nodeVar10, nodeVar11, nodeVar12 );

	return mx_gradient_scale3d_1( nodeVar13 );

}

fn interleavedGradientNoise ( position : vec2<f32> ) -> f32 {

	


	return fract( ( 52.9829189 * fract( dot( position, vec2<f32>( 0.06711056, 0.00583715 ) ) ) ) );

}

fn V_GGX_SmithCorrelated ( alpha : f32, dotNL : f32, dotNV : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = ( alpha * alpha );

	return ( 0.5 / max( ( ( dotNL * sqrt( ( nodeVar0 + ( ( 1.0 - nodeVar0 ) * ( dotNV * dotNV ) ) ) ) ) + ( dotNV * sqrt( ( nodeVar0 + ( ( 1.0 - nodeVar0 ) * ( dotNL * dotNL ) ) ) ) ) ), 0.000001 ) );

}

fn D_GGX ( alpha : f32, dotNH : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	nodeVar0 = ( alpha * alpha );
	nodeVar1 = ( 1.0 - ( ( dotNH * dotNH ) * ( 1.0 - nodeVar0 ) ) );

	return ( ( nodeVar0 / ( nodeVar1 * nodeVar1 ) ) * 0.3183098861837907 );

}

fn roughnessToMip ( roughness : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = 0.0;

	if ( ( roughness >= 0.8 ) ) {

		nodeVar0 = ( ( ( ( 1.0 - roughness ) * ( -1.0 - -2.0 ) ) / ( 1.0 - 0.8 ) ) + -2.0 );
		

	} else {


		if ( ( roughness >= 0.4 ) ) {

			nodeVar0 = ( ( ( ( 0.8 - roughness ) * ( 2.0 - -1.0 ) ) / ( 0.8 - 0.4 ) ) + -1.0 );
			

		} else {


			if ( ( roughness >= 0.305 ) ) {

				nodeVar0 = ( ( ( ( 0.4 - roughness ) * ( 3.0 - 2.0 ) ) / ( 0.4 - 0.305 ) ) + 2.0 );
				

			} else {


				if ( ( roughness >= 0.21 ) ) {

					nodeVar0 = ( ( ( ( 0.305 - roughness ) * ( 4.0 - 3.0 ) ) / ( 0.305 - 0.21 ) ) + 3.0 );
					

				} else {

					nodeVar0 = ( -2.0 * log2( ( 1.16 * roughness ) ) );
					

				}

				

			}

			

		}

		

	}


	return nodeVar0;

}

fn getFace ( direction : vec3<f32> ) -> f32 {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : f32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;

	nodeVar0 = abs( direction );
	nodeVar1 = -1.0;

	if ( ( nodeVar0.x > nodeVar0.z ) ) {


		if ( ( nodeVar0.x > nodeVar0.y ) ) {


			if ( ( direction.x > 0.0 ) ) {

				nodeVar2 = 0.0;

			} else {

				nodeVar2 = 3.0;

			}

			nodeVar1 = nodeVar2;
			

		} else {


			if ( ( direction.y > 0.0 ) ) {

				nodeVar3 = 1.0;

			} else {

				nodeVar3 = 4.0;

			}

			nodeVar1 = nodeVar3;
			

		}

		

	} else {


		if ( ( nodeVar0.z > nodeVar0.y ) ) {


			if ( ( direction.z > 0.0 ) ) {

				nodeVar4 = 2.0;

			} else {

				nodeVar4 = 5.0;

			}

			nodeVar1 = nodeVar4;
			

		} else {


			if ( ( direction.y > 0.0 ) ) {

				nodeVar5 = 1.0;

			} else {

				nodeVar5 = 4.0;

			}

			nodeVar1 = nodeVar5;
			

		}

		

	}


	return nodeVar1;

}

fn getUV ( direction : vec3<f32>, face : f32 ) -> vec2<f32> {

	var nodeVar0 : vec2<f32>;

	nodeVar0 = vec2<f32>( 0.0, 0.0 );

	if ( ( face == 0.0 ) ) {

		nodeVar0 = ( vec2<f32>( direction.z, direction.y ) / vec2<f32>( abs( direction.x ) ) );
		

	} else {


		if ( ( face == 1.0 ) ) {

			nodeVar0 = ( vec2<f32>( ( - direction.x ), ( - direction.z ) ) / vec2<f32>( abs( direction.y ) ) );
			

		} else {


			if ( ( face == 2.0 ) ) {

				nodeVar0 = ( vec2<f32>( ( - direction.x ), direction.y ) / vec2<f32>( abs( direction.z ) ) );
				

			} else {


				if ( ( face == 3.0 ) ) {

					nodeVar0 = ( vec2<f32>( ( - direction.z ), direction.y ) / vec2<f32>( abs( direction.x ) ) );
					

				} else {


					if ( ( face == 4.0 ) ) {

						nodeVar0 = ( vec2<f32>( ( - direction.x ), direction.z ) / vec2<f32>( abs( direction.y ) ) );
						

					} else {

						nodeVar0 = ( vec2<f32>( direction.x, direction.y ) / vec2<f32>( abs( direction.z ) ) );
						

					}

					

				}

				

			}

			

		}

		

	}


	return ( vec2<f32>( 0.5 ) * ( nodeVar0 + vec2<f32>( 1.0 ) ) );

}



@fragment
fn main( @location( 0 ) v_normalViewGeometry : vec3<f32>,
	@location( 1 ) v_positionWorld : vec3<f32>,
	@location( 2 ) v_positionViewDirection : vec3<f32>,
	@builtin( position ) fragCoord : vec4<f32> ) -> OutputStruct {

	// flow
	// code

	DiffuseColor = vec4<f32>( object.nodeUniform0, 1.0 );
	DiffuseColor.w = ( DiffuseColor.w * object.nodeUniform1 );
	DiffuseColor.w = 1.0;
	Metalness = object.nodeUniform2;
	normalViewGeometry = normalize( v_normalViewGeometry );
	nodeVar0 = max( abs( dpdx( normalViewGeometry ) ), abs( - dpdy( normalViewGeometry ) ) );
	Roughness = min( ( max( object.nodeUniform3, 0.0525 ) + max( max( nodeVar0.x, nodeVar0.y ), nodeVar0.z ) ), 1.0 );
	IOR = object.nodeUniform6;
	nodeVar1 = ( ( IOR - 1.0 ) / ( IOR + 1.0 ) );
	SpecularColor = ( min( ( vec3<f32>( ( nodeVar1 * nodeVar1 ) ) * object.nodeUniform7 ), vec3<f32>( 1.0, 1.0, 1.0 ) ) * vec3<f32>( object.nodeUniform8 ) );
	SpecularColorBlended = mix( SpecularColor, DiffuseColor.xyz, Metalness );
	SpecularF90 = mix( object.nodeUniform8, 1.0, Metalness );
	DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - object.nodeUniform2 ) ) );
	Transmission = object.nodeUniform9;
	Thickness = object.nodeUniform10;
	AttenuationDistance = object.nodeUniform11;
	AttenuationColor = object.nodeUniform12;
	EmissiveColor = ( object.nodeUniform13 * vec3<f32>( object.nodeUniform14 ) );
	glassV = normalize( ( render.cameraPosition - v_positionWorld ) );
	NORMAL_normalView = normalViewGeometry;
	normalView = NORMAL_normalView;
	normalWorld = normalize( ( vec4<f32>( normalView, 0.0 ) * render.cameraViewMatrix ).xyz );
	glassN = normalWorld;

	if ( ( object.nodeUniform18 > 0.0 ) ) {

		glassN = normalize( ( glassN + ( ( ( mx_perlin_noise_vec3_1( ( ( v_positionWorld * vec3<f32>( object.nodeUniform19 ) ) + vec3<f32>( 0.0, ( render.nodeUniform20 * object.nodeUniform21 ), 0.0 ) ) ) * vec3<f32>( 1.0 ) ) + vec3<f32>( 0.0 ) ) * vec3<f32>( object.nodeUniform18 ) ) ) );
		

	}

	glassModelScale = vec3<f32>( length( ( object.nodeUniform22 * vec4<f32>( 1.0, 0.0, 0.0, 0.0 ) ).xyz ), length( ( object.nodeUniform22 * vec4<f32>( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), length( ( object.nodeUniform22 * vec4<f32>( 0.0, 0.0, 1.0, 0.0 ) ).xyz ) );
	nodeVar2 = refract( ( - glassV ), glassN, ( 1.0 / IOR ) );

	if ( ( dot( nodeVar2, nodeVar2 ) < 1e-8 ) ) {

		nodeVar3 = ( - glassN );

	} else {

		nodeVar3 = nodeVar2;

	}

	glassOffG = ( normalize( nodeVar3 ) * ( glassModelScale * vec3<f32>( object.nodeUniform23 ) ) );
	nodeVar4 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + glassOffG ), 1.0 ) ) );
	nodeVar5 = ( ( ( nodeVar4.xy / vec2<f32>( nodeVar4.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	nodeVar6 = vec2<f32>( nodeVar5.x, ( 1.0 - nodeVar5.y ) );
	glassUvG = clamp( mix( ( fragCoord.xy / object.nodeUniform24 ), nodeVar6, clamp( ( min( min( nodeVar6.x, nodeVar6.y ), min( ( 1.0 - nodeVar6.x ), ( 1.0 - nodeVar6.y ) ) ) / max( object.nodeUniform26, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	nodeVar7 = ( ( ( IOR - 1.0 ) * object.nodeUniform27 ) * 0.025 );
	nodeVar8 = refract( ( - glassV ), glassN, ( 1.0 / max( ( IOR - nodeVar7 ), 1.0 ) ) );

	if ( ( dot( nodeVar8, nodeVar8 ) < 1e-8 ) ) {

		nodeVar9 = ( - glassN );

	} else {

		nodeVar9 = nodeVar8;

	}

	nodeVar10 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + ( normalize( nodeVar9 ) * ( glassModelScale * vec3<f32>( object.nodeUniform23 ) ) ) ), 1.0 ) ) );
	nodeVar11 = ( ( ( nodeVar10.xy / vec2<f32>( nodeVar10.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	nodeVar12 = vec2<f32>( nodeVar11.x, ( 1.0 - nodeVar11.y ) );
	glassUvR = clamp( mix( ( fragCoord.xy / object.nodeUniform24 ), nodeVar12, clamp( ( min( min( nodeVar12.x, nodeVar12.y ), min( ( 1.0 - nodeVar12.x ), ( 1.0 - nodeVar12.y ) ) ) / max( object.nodeUniform26, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	nodeVar13 = refract( ( - glassV ), glassN, ( 1.0 / ( IOR + nodeVar7 ) ) );

	if ( ( dot( nodeVar13, nodeVar13 ) < 1e-8 ) ) {

		nodeVar14 = ( - glassN );

	} else {

		nodeVar14 = nodeVar13;

	}

	nodeVar15 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + ( normalize( nodeVar14 ) * ( glassModelScale * vec3<f32>( object.nodeUniform23 ) ) ) ), 1.0 ) ) );
	nodeVar16 = ( ( ( nodeVar15.xy / vec2<f32>( nodeVar15.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	nodeVar17 = vec2<f32>( nodeVar16.x, ( 1.0 - nodeVar16.y ) );
	glassUvB = clamp( mix( ( fragCoord.xy / object.nodeUniform24 ), nodeVar17, clamp( ( min( min( nodeVar17.x, nodeVar17.y ), min( ( 1.0 - nodeVar17.x ), ( 1.0 - nodeVar17.y ) ) ) / max( object.nodeUniform26, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	nodeVar18 = max( length( ( dpdx( glassUvG ) * object.nodeUniform28 ) ), length( ( - dpdy( glassUvG ) * object.nodeUniform28 ) ) );
	glassLod = clamp( max( log2( max( nodeVar18, 1.0 ) ), ( ( ( object.nodeUniform3 * clamp( ( ( IOR * 2.0 ) - 2.0 ), 0.0, 1.0 ) ) * log2( object.nodeUniform29.x ) ) + log2( ( object.nodeUniform28.x / object.nodeUniform29.x ) ) ) ), 0.0, ( object.nodeUniform30 - 1.0 ) );
	glassAcc = vec3<f32>( 0.0, 0.0, 0.0 );
	glassAccA = 0.0;

	for ( var i : i32 = 0; i < 4; i ++ ) {


		if ( ( object.nodeUniform27 > 0.0 ) ) {

			nodeVar19 = ( ( f32( i ) * 2.399963229728653 ) + ( interleavedGradientNoise( fragCoord.xy ) * 6.283185307179586 ) );
			nodeVar20 = ( ( vec2<f32>( cos( nodeVar19 ), sin( nodeVar19 ) ) * vec2<f32>( ( sqrt( ( ( f32( i ) + 0.5 ) / 4.0 ) ) * ( ( object.nodeUniform32 * object.nodeUniform33 ) * clamp( ( nodeVar18 * ( object.nodeUniform29.x / object.nodeUniform28.x ) ), 0.2, 1.0 ) ) ) ) ) / object.nodeUniform29 );
			nodeVar21 = textureSampleLevel( nodeUniform31, nodeUniform31_sampler, ( glassUvR + nodeVar20 ), glassLod );
			nodeVar22 = textureSampleLevel( nodeUniform31, nodeUniform31_sampler, ( glassUvG + nodeVar20 ), glassLod );
			nodeVar23 = textureSampleLevel( nodeUniform31, nodeUniform31_sampler, ( glassUvB + nodeVar20 ), glassLod );
			glassAcc = ( glassAcc + vec3<f32>( nodeVar21.x, nodeVar22.y, nodeVar23.z ) );
			glassAccA = ( glassAccA + ( ( ( nodeVar21.w + nodeVar22.w ) + nodeVar23.w ) / 3.0 ) );
			

		} else {

			nodeVar24 = ( ( f32( i ) * 2.399963229728653 ) + ( interleavedGradientNoise( fragCoord.xy ) * 6.283185307179586 ) );
			nodeVar25 = textureSampleLevel( nodeUniform31, nodeUniform31_sampler, ( glassUvG + ( ( vec2<f32>( cos( nodeVar24 ), sin( nodeVar24 ) ) * vec2<f32>( ( sqrt( ( ( f32( i ) + 0.5 ) / 4.0 ) ) * ( ( object.nodeUniform32 * object.nodeUniform33 ) * clamp( ( nodeVar18 * ( object.nodeUniform29.x / object.nodeUniform28.x ) ), 0.2, 1.0 ) ) ) ) ) / object.nodeUniform29 ) ), glassLod );
			glassAcc = ( glassAcc + nodeVar25.xyz );
			glassAccA = ( glassAccA + nodeVar25.w );
			

		}


	}

	glassAcc = ( glassAcc / vec3<f32>( 4.0 ) );
	glassAccA = ( glassAccA / 4.0 );

	if ( ( object.nodeUniform34 > 0.5 ) ) {


		if ( ( object.nodeUniform37 >= 0.0 ) ) {

			nodeVar27 = object.nodeUniform37;

		} else {

			nodeVar27 = length( glassOffG );

		}

		nodeVar26 = exp( ( ( - ( ( - log( max( object.nodeUniform35, vec3<f32>( 0.0001, 0.0001, 0.0001 ) ) ) ) / vec3<f32>( max( object.nodeUniform36, 0.0001 ) ) ) ) * vec3<f32>( nodeVar27 ) ) );

	} else {

		nodeVar26 = vec3<f32>( 1.0, 1.0, 1.0 );

	}

	glassT = nodeVar26;
	nodeVar28 = textureSample( nodeUniform38, nodeUniform38_sampler, vec2<f32>( Roughness, clamp( dot( normalWorld, glassV ), 0.0, 1.0 ) ) );
	nodeVar29 = ( DiffuseContribution * glassT );
	glassBackdrop = vec4<f32>( ( ( ( vec3<f32>( 1.0 ) - ( ( SpecularColorBlended * vec3<f32>( nodeVar28.xy.x ) ) + vec3<f32>( ( SpecularF90 * nodeVar28.xy.y ) ) ) ) * nodeVar29 ) * glassAcc ), ( 1.0 - ( ( 1.0 - glassAccA ) * ( ( ( nodeVar29.x + nodeVar29.y ) + nodeVar29.z ) / 3.0 ) ) ) );

	if ( ( object.nodeUniform39 == 1.0 ) ) {

		glassBackdrop = vec4<f32>( ( abs( ( glassUvG - ( fragCoord.xy / object.nodeUniform24 ) ) ) * vec2<f32>( 50.0 ) ), 0.0, 1.0 );
		

	}


	if ( ( object.nodeUniform39 == 2.0 ) ) {

		glassBackdrop = vec4<f32>( vec3<f32>( ( glassLod / max( ( object.nodeUniform30 - 1.0 ), 1.0 ) ) ), 1.0 );
		

	}


	if ( ( object.nodeUniform39 == 3.0 ) ) {

		glassBackdrop = vec4<f32>( glassT, 1.0 );
		

	}


	if ( ( object.nodeUniform39 == 4.0 ) ) {

		glassBackdrop = vec4<f32>( glassAcc, 1.0 );
		

	}

	nodeVar30 = mix( 1.0, glassBackdrop.w, Transmission );
	nodeVar31 = ( DiffuseColor.w * nodeVar30 );
	DiffuseColor.w = nodeVar31;
	nodeVar32 = ( render.nodeUniform40 - render.nodeUniform41 );
	nodeVar33 = vec4<f32>( nodeVar32, 0.0 );
	nodeVar34 = ( render.cameraViewMatrix * nodeVar33 );
	nodeVar35 = normalize( nodeVar34.xyz );
	nodeVar36 = nodeVar35;
	nodeVar37 = dot( normalView, nodeVar36 );
	nodeVar38 = ( vec3<f32>( clamp( nodeVar37, 0.0, 1.0 ) ) * render.nodeUniform42 );
	nodeVar39 = nodeVar38;
	directDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar40 = ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) );
	nodeVar41 = ( nodeVar39 * nodeVar40 );
	nodeVar42 = ( directDiffuse + nodeVar41 );
	directDiffuse = nodeVar42;
	directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	positionViewDirection = normalize( v_positionViewDirection );
	nodeVar43 = normalize( ( nodeVar36 + positionViewDirection ) );
	nodeVar44 = clamp( dot( positionViewDirection, nodeVar43 ), 0.0, 1.0 );
	nodeVar45 = exp2( ( ( ( nodeVar44 * -5.55473 ) - 6.98316 ) * nodeVar44 ) );
	nodeVar46 = ( Roughness * Roughness );
	nodeVar47 = textureSample( nodeUniform38, nodeUniform38_sampler, vec2<f32>( Roughness, clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) );
	nodeVar48 = textureSample( nodeUniform38, nodeUniform38_sampler, vec2<f32>( Roughness, clamp( dot( normalView, nodeVar36 ), 0.0, 1.0 ) ) );
	nodeVar49 = ( SpecularColorBlended + ( ( vec3<f32>( 1.0 ) - SpecularColorBlended ) * vec3<f32>( 0.047619 ) ) );
	nodeVar50 = ( 1.0 - ( nodeVar47.xy.x + nodeVar47.xy.y ) );
	nodeVar51 = ( 1.0 - ( nodeVar48.xy.x + nodeVar48.xy.y ) );
	nodeVar52 = ( ( ( ( ( SpecularColorBlended * vec3<f32>( ( 1.0 - nodeVar45 ) ) ) + vec3<f32>( ( 1.0 * nodeVar45 ) ) ) * vec3<f32>( V_GGX_SmithCorrelated( nodeVar46, clamp( dot( normalView, nodeVar36 ), 0.0, 1.0 ), clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ) ) * vec3<f32>( D_GGX( nodeVar46, clamp( dot( normalView, nodeVar43 ), 0.0, 1.0 ) ) ) ) + ( ( ( ( ( ( SpecularColorBlended * vec3<f32>( nodeVar47.xy.x ) ) + vec3<f32>( ( 1.0 * nodeVar47.xy.y ) ) ) * ( ( SpecularColorBlended * vec3<f32>( nodeVar48.xy.x ) ) + vec3<f32>( ( 1.0 * nodeVar48.xy.y ) ) ) ) * nodeVar49 ) / ( ( vec3<f32>( 1.0 ) - ( ( vec3<f32>( ( nodeVar50 * nodeVar51 ) ) * nodeVar49 ) * nodeVar49 ) ) + vec3<f32>( 0.000001 ) ) ) * vec3<f32>( ( nodeVar50 * nodeVar51 ) ) ) );
	nodeVar53 = ( nodeVar39 * nodeVar52 );
	nodeVar54 = ( directSpecular + nodeVar53 );
	directSpecular = nodeVar54;
	irradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar55 = ( irradiance + render.nodeUniform43 );
	irradiance = nodeVar55;
	radiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar56 = clamp( roughnessToMip( Roughness ), -2.0, object.nodeUniform44 );
	nodeVar57 = floor( nodeVar56 );
	nodeVar58 = nodeVar57;
	nodeVar59 = normalize( ( render.cameraWorldMatrix * vec4<f32>( normalize( mix( reflect( ( - positionViewDirection ), normalView ), normalView, ( ( ( Roughness * Roughness ) * Roughness ) * Roughness ) ) ), 0.0 ) ).xyz );
	nodeVar60 = getFace( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( nodeVar59.x, ( - nodeVar59.y ), nodeVar59.z ), 1.0 ) ).xyz );
	nodeVar61 = max( ( 4.0 - nodeVar58 ), 0.0 );
	nodeVar58 = max( nodeVar58, 4.0 );
	nodeVar62 = exp2( nodeVar58 );
	nodeVar63 = ( ( getUV( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( nodeVar59.x, ( - nodeVar59.y ), nodeVar59.z ), 1.0 ) ).xyz, nodeVar60 ) * vec2<f32>( ( nodeVar62 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

	if ( ( nodeVar60 > 2.0 ) ) {

		nodeVar63.y = ( nodeVar63.y + nodeVar62 );
		nodeVar60 = ( nodeVar60 - 3.0 );
		

	}

	nodeVar63.x = ( nodeVar63.x + ( nodeVar60 * nodeVar62 ) );
	nodeVar63.x = ( nodeVar63.x + ( nodeVar61 * ( 3.0 * 16.0 ) ) );
	nodeVar63.y = ( nodeVar63.y + ( 4.0 * ( exp2( object.nodeUniform44 ) - nodeVar62 ) ) );
	nodeVar63.x = ( nodeVar63.x * object.nodeUniform47 );
	nodeVar63.y = ( nodeVar63.y * object.nodeUniform48 );
	nodeVar64 = textureSampleGrad( nodeUniform49, nodeUniform49_sampler, nodeVar63, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
	nodeVar65 = nodeVar64.xyz;
	nodeVar66 = fract( nodeVar56 );

	if ( ( nodeVar66 != 0.0 ) ) {

		nodeVar67 = ( nodeVar57 + 1.0 );
		nodeVar68 = getFace( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( nodeVar59.x, ( - nodeVar59.y ), nodeVar59.z ), 1.0 ) ).xyz );
		nodeVar69 = max( ( 4.0 - nodeVar67 ), 0.0 );
		nodeVar67 = max( nodeVar67, 4.0 );
		nodeVar70 = exp2( nodeVar67 );
		nodeVar71 = ( ( getUV( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( nodeVar59.x, ( - nodeVar59.y ), nodeVar59.z ), 1.0 ) ).xyz, nodeVar68 ) * vec2<f32>( ( nodeVar70 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

		if ( ( nodeVar68 > 2.0 ) ) {

			nodeVar71.y = ( nodeVar71.y + nodeVar70 );
			nodeVar68 = ( nodeVar68 - 3.0 );
			

		}

		nodeVar71.x = ( nodeVar71.x + ( nodeVar68 * nodeVar70 ) );
		nodeVar71.x = ( nodeVar71.x + ( nodeVar69 * ( 3.0 * 16.0 ) ) );
		nodeVar71.y = ( nodeVar71.y + ( 4.0 * ( exp2( object.nodeUniform44 ) - nodeVar70 ) ) );
		nodeVar71.x = ( nodeVar71.x * object.nodeUniform47 );
		nodeVar71.y = ( nodeVar71.y * object.nodeUniform48 );
		nodeVar72 = textureSampleGrad( nodeUniform49, nodeUniform49_sampler, nodeVar71, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
		nodeVar73 = nodeVar72.xyz;
		nodeVar65 = mix( nodeVar65, nodeVar73, nodeVar66 );
		

	}

	nodeVar74 = ( radiance + ( nodeVar65 * vec3<f32>( object.nodeUniform50 ) ) );
	radiance = nodeVar74;
	iblIrradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar75 = clamp( roughnessToMip( 1.0 ), -2.0, object.nodeUniform44 );
	nodeVar76 = floor( nodeVar75 );
	nodeVar77 = nodeVar76;
	nodeVar78 = getFace( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz );
	nodeVar79 = max( ( 4.0 - nodeVar77 ), 0.0 );
	nodeVar77 = max( nodeVar77, 4.0 );
	nodeVar80 = exp2( nodeVar77 );
	nodeVar81 = ( ( getUV( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz, nodeVar78 ) * vec2<f32>( ( nodeVar80 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

	if ( ( nodeVar78 > 2.0 ) ) {

		nodeVar81.y = ( nodeVar81.y + nodeVar80 );
		nodeVar78 = ( nodeVar78 - 3.0 );
		

	}

	nodeVar81.x = ( nodeVar81.x + ( nodeVar78 * nodeVar80 ) );
	nodeVar81.x = ( nodeVar81.x + ( nodeVar79 * ( 3.0 * 16.0 ) ) );
	nodeVar81.y = ( nodeVar81.y + ( 4.0 * ( exp2( object.nodeUniform44 ) - nodeVar80 ) ) );
	nodeVar81.x = ( nodeVar81.x * object.nodeUniform47 );
	nodeVar81.y = ( nodeVar81.y * object.nodeUniform48 );
	nodeVar82 = textureSampleGrad( nodeUniform49, nodeUniform49_sampler, nodeVar81, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
	nodeVar83 = nodeVar82.xyz;
	nodeVar84 = fract( nodeVar75 );

	if ( ( nodeVar84 != 0.0 ) ) {

		nodeVar85 = ( nodeVar76 + 1.0 );
		nodeVar86 = getFace( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz );
		nodeVar87 = max( ( 4.0 - nodeVar85 ), 0.0 );
		nodeVar85 = max( nodeVar85, 4.0 );
		nodeVar88 = exp2( nodeVar85 );
		nodeVar89 = ( ( getUV( ( object.nodeUniform45 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz, nodeVar86 ) * vec2<f32>( ( nodeVar88 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

		if ( ( nodeVar86 > 2.0 ) ) {

			nodeVar89.y = ( nodeVar89.y + nodeVar88 );
			nodeVar86 = ( nodeVar86 - 3.0 );
			

		}

		nodeVar89.x = ( nodeVar89.x + ( nodeVar86 * nodeVar88 ) );
		nodeVar89.x = ( nodeVar89.x + ( nodeVar87 * ( 3.0 * 16.0 ) ) );
		nodeVar89.y = ( nodeVar89.y + ( 4.0 * ( exp2( object.nodeUniform44 ) - nodeVar88 ) ) );
		nodeVar89.x = ( nodeVar89.x * object.nodeUniform47 );
		nodeVar89.y = ( nodeVar89.y * object.nodeUniform48 );
		nodeVar90 = textureSampleGrad( nodeUniform49, nodeUniform49_sampler, nodeVar89, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
		nodeVar91 = nodeVar90.xyz;
		nodeVar83 = mix( nodeVar83, nodeVar91, nodeVar84 );
		

	}

	nodeVar92 = ( iblIrradiance + ( ( nodeVar83 * vec3<f32>( 3.141592653589793 ) ) * vec3<f32>( object.nodeUniform50 ) ) );
	iblIrradiance = nodeVar92;
	nodeVar93 = ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) );
	nodeVar94 = ( irradiance * nodeVar93 );
	nodeVar95 = nodeVar94;
	indirectDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar96 = ( indirectDiffuse + nodeVar95 );
	indirectDiffuse = nodeVar96;
	singleScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	singleScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar97 = dot( normalView, positionViewDirection );
	nodeVar98 = textureSample( nodeUniform38, nodeUniform38_sampler, vec2<f32>( Roughness, clamp( nodeVar97, 0.0, 1.0 ) ) );
	nodeVar99 = ( SpecularColor * vec3<f32>( nodeVar98.xy.x ) );
	nodeVar100 = ( SpecularF90 * nodeVar98.xy.y );
	nodeVar101 = ( nodeVar99 + vec3<f32>( nodeVar100 ) );
	nodeVar102 = ( singleScatteringDielectric + nodeVar101 );
	singleScatteringDielectric = nodeVar102;
	nodeVar103 = ( vec3<f32>( 1.0 ) - SpecularColor );
	nodeVar104 = nodeVar103;
	nodeVar105 = ( nodeVar104 * vec3<f32>( 0.047619 ) );
	nodeVar106 = ( SpecularColor + nodeVar105 );
	nodeVar107 = ( nodeVar101 * nodeVar106 );
	nodeVar108 = ( nodeVar98.xy.x + nodeVar98.xy.y );
	nodeVar109 = ( 1.0 - nodeVar108 );
	nodeVar110 = nodeVar109;
	nodeVar111 = ( vec3<f32>( nodeVar110 ) * nodeVar106 );
	nodeVar112 = ( vec3<f32>( 1.0 ) - nodeVar111 );
	nodeVar113 = nodeVar112;
	nodeVar114 = ( nodeVar107 / nodeVar113 );
	nodeVar115 = ( nodeVar114 * vec3<f32>( nodeVar110 ) );
	nodeVar116 = ( multiScatteringDielectric + nodeVar115 );
	multiScatteringDielectric = nodeVar116;
	nodeVar117 = dot( normalView, positionViewDirection );
	nodeVar118 = textureSample( nodeUniform38, nodeUniform38_sampler, vec2<f32>( Roughness, clamp( nodeVar117, 0.0, 1.0 ) ) );
	nodeVar119 = ( DiffuseColor.xyz * vec3<f32>( nodeVar118.xy.x ) );
	nodeVar120 = ( SpecularF90 * nodeVar118.xy.y );
	nodeVar121 = ( nodeVar119 + vec3<f32>( nodeVar120 ) );
	nodeVar122 = ( singleScatteringMetallic + nodeVar121 );
	singleScatteringMetallic = nodeVar122;
	nodeVar123 = ( vec3<f32>( 1.0 ) - DiffuseColor.xyz );
	nodeVar124 = nodeVar123;
	nodeVar125 = ( nodeVar124 * vec3<f32>( 0.047619 ) );
	nodeVar126 = ( DiffuseColor.xyz + nodeVar125 );
	nodeVar127 = ( nodeVar121 * nodeVar126 );
	nodeVar128 = ( nodeVar118.xy.x + nodeVar118.xy.y );
	nodeVar129 = ( 1.0 - nodeVar128 );
	nodeVar130 = nodeVar129;
	nodeVar131 = ( vec3<f32>( nodeVar130 ) * nodeVar126 );
	nodeVar132 = ( vec3<f32>( 1.0 ) - nodeVar131 );
	nodeVar133 = nodeVar132;
	nodeVar134 = ( nodeVar127 / nodeVar133 );
	nodeVar135 = ( nodeVar134 * vec3<f32>( nodeVar130 ) );
	nodeVar136 = ( multiScatteringMetallic + nodeVar135 );
	multiScatteringMetallic = nodeVar136;
	nodeVar137 = mix( singleScatteringDielectric, singleScatteringMetallic, Metalness );
	nodeVar138 = ( radiance * nodeVar137 );
	nodeVar139 = mix( multiScatteringDielectric, multiScatteringMetallic, Metalness );
	nodeVar140 = ( iblIrradiance * vec3<f32>( 0.3183098861837907 ) );
	nodeVar141 = ( nodeVar139 * nodeVar140 );
	nodeVar142 = ( nodeVar138 + nodeVar141 );
	nodeVar143 = nodeVar142;
	nodeVar144 = ( singleScatteringDielectric + multiScatteringDielectric );
	nodeVar145 = ( vec3<f32>( 1.0 ) - nodeVar144 );
	nodeVar146 = nodeVar145;
	nodeVar147 = ( DiffuseContribution * nodeVar146 );
	nodeVar148 = ( nodeVar147 * nodeVar140 );
	nodeVar149 = nodeVar148;
	indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar150 = ( indirectSpecular + nodeVar143 );
	indirectSpecular = nodeVar150;
	nodeVar151 = ( indirectDiffuse + nodeVar149 );
	indirectDiffuse = nodeVar151;
	ambientOcclusion = 1.0;
	nodeVar152 = ( indirectDiffuse * vec3<f32>( ambientOcclusion ) );
	indirectDiffuse = nodeVar152;
	nodeVar153 = dot( normalView, positionViewDirection );
	nodeVar154 = ( clamp( nodeVar153, 0.0, 1.0 ) + ambientOcclusion );
	nodeVar155 = ( Roughness * -16.0 );
	nodeVar156 = ( 1.0 - nodeVar155 );
	nodeVar157 = nodeVar156;
	nodeVar158 = ( - nodeVar157 );
	nodeVar159 = exp2( nodeVar158 );
	nodeVar160 = pow( nodeVar154, nodeVar159 );
	nodeVar161 = ( 1.0 - nodeVar160 );
	nodeVar162 = nodeVar161;
	nodeVar163 = ( ambientOcclusion - nodeVar162 );
	nodeVar164 = ( indirectSpecular * vec3<f32>( clamp( nodeVar163, 0.0, 1.0 ) ) );
	indirectSpecular = nodeVar164;
	nodeVar165 = ( directDiffuse + indirectDiffuse );
	nodeVar166 = mix( vec4<f32>( nodeVar165, 1.0 ), glassBackdrop, Transmission );
	totalDiffuse = nodeVar166.xyz;
	nodeVar167 = ( directSpecular + indirectSpecular );
	totalSpecular = nodeVar167;
	nodeVar168 = ( totalDiffuse + totalSpecular );
	outgoingLight = nodeVar168;
	nodeVar169 = max( vec4<f32>( ( outgoingLight + EmissiveColor ), DiffuseColor.w ), vec4<f32>( 0.0 ) );
	Output = nodeVar169;

	// result

	output.color = nodeVar169;

	return output;

}
